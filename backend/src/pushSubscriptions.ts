/**
 * pushSubscriptions.ts — database storage for Web Push subscriptions (#355).
 *
 * One row per (user, browser-endpoint). A subscription is the browser's
 * `PushSubscription` JSON: an `endpoint` URL plus two encryption keys
 * (`p256dh`, `auth`). `endpoint` is UNIQUE — re-subscribing from the
 * same browser upserts rather than duplicating, and re-owns the row to
 * the current user (a shared device that switches accounts must not
 * push the old user's sessions to the new user's browser).
 *
 * Schema: migration v14 in db.ts.
 */

import { randomUUID } from "node:crypto";
import { dbQuery } from "./db.js";

/**
 * Per-user cap on stored subscriptions (#415 review). Without it, an
 * authed user can POST synthetic `https://` endpoints (endpoint validity
 * isn't verifiable at subscribe time — only a real push service's 404/410
 * on send prunes) to bloat the database AND balloon the bell-sweeper's per-trigger
 * fan-out to O(N) concurrent HTTPS calls. 20 devices is already generous.
 * Same guard shape as MAX_TEMPLATES_PER_USER.
 */
export const MAX_PUSH_SUBSCRIPTIONS_PER_USER = 20;

export class PushQuotaExceededError extends Error {
	constructor() {
		super(`Push subscription limit (${MAX_PUSH_SUBSCRIPTIONS_PER_USER}) reached`);
		this.name = "PushQuotaExceededError";
	}
}

export interface PushSubscriptionRow {
	endpoint: string;
	p256dh: string;
	auth: string;
}

/** The notice kinds a subscription can turn off (#893 R-B). */
export const PUSH_KINDS = ["question", "uncertain", "goal", "session"] as const;
export type PushKind = (typeof PUSH_KINDS)[number];
export type PushPrefs = Record<PushKind, boolean>;

/** The stored JSON as the full set: a missing or non-boolean key is on. */
export function parsePrefs(raw: string | null | undefined): PushPrefs {
	let o: Record<string, unknown> = {};
	try {
		const v = JSON.parse(raw ?? "{}") as unknown;
		if (v && typeof v === "object" && !Array.isArray(v)) o = v as Record<string, unknown>;
	} catch {
		// Unparseable: everything on, as a fresh row.
	}
	return Object.fromEntries(PUSH_KINDS.map((k) => [k, o[k] !== false])) as PushPrefs;
}

/**
 * Upsert a subscription for `userId`. Keyed on the UNIQUE `endpoint`:
 * ON CONFLICT re-points the row to this user and refreshes the keys (a
 * browser can rotate its `p256dh`/`auth` when the subscription is
 * re-created). Idempotent — the frontend re-registers on every load.
 */
export async function upsertSubscription(userId: string, sub: PushSubscriptionRow): Promise<void> {
	// Cap only NEW endpoints: re-subscribing an existing browser is an
	// UPDATE (re-owns / refreshes keys) and must always succeed even at the
	// cap — otherwise a user who hit the limit could never rotate a device's
	// keys. So gate on "does this endpoint already exist?" first. Read-then-
	// write, racy under same-user concurrent subscribes (a benign v1 gap:
	// worst case a couple of rows over the cap, same shape as the #202
	// budget check) — the point read is cheap and subscribe is rare.
	const existing = await dbQuery<{ one: number }>(
		"SELECT 1 AS one FROM push_subscriptions WHERE endpoint = ?",
		[sub.endpoint],
	);
	if (existing.results.length === 0) {
		const count = await dbQuery<{ n: number }>(
			"SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?",
			[userId],
		);
		if ((count.results[0]?.n ?? 0) >= MAX_PUSH_SUBSCRIPTIONS_PER_USER) {
			throw new PushQuotaExceededError();
		}
	}
	await dbQuery(
		"INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth) " +
			"VALUES (?, ?, ?, ?, ?) " +
			"ON CONFLICT(endpoint) DO UPDATE SET " +
			// Another account taking the browser starts from the defaults:
			// the previous one's choices are not its own.
			"prefs = CASE WHEN user_id = excluded.user_id THEN prefs ELSE '{}' END, " +
			"user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth",
		[randomUUID(), userId, sub.endpoint, sub.p256dh, sub.auth],
	);
}

/** Every subscription owned by `userId` — the send fan-out set, with its prefs. */
export async function listSubscriptionsForUser(
	userId: string,
): Promise<Array<PushSubscriptionRow & { prefs: PushPrefs }>> {
	const result = await dbQuery<PushSubscriptionRow & { prefs: string }>(
		"SELECT endpoint, p256dh, auth, prefs FROM push_subscriptions WHERE user_id = ?",
		[userId],
	);
	return result.results.map((r) => ({ ...r, prefs: parsePrefs(r.prefs) }));
}

/** The caller's own subscription's prefs; null when the endpoint is not theirs. */
export async function getOwnPrefs(userId: string, endpoint: string): Promise<PushPrefs | null> {
	const r = await dbQuery<{ prefs: string }>(
		"SELECT prefs FROM push_subscriptions WHERE endpoint = ? AND user_id = ?",
		[endpoint, userId],
	);
	return r.results[0] ? parsePrefs(r.results[0].prefs) : null;
}

/**
 * Changes some kinds of the caller's own subscription, in one statement
 * (`json_patch` merges, so two devices' — or two tabs' — changes of
 * different kinds never undo each other). Null when the endpoint is not theirs.
 */
export async function patchOwnPrefs(
	userId: string,
	endpoint: string,
	patch: Partial<PushPrefs>,
): Promise<PushPrefs | null> {
	const r = await dbQuery<{ prefs: string }>(
		"UPDATE push_subscriptions SET prefs = json_patch(prefs, ?) " +
			"WHERE endpoint = ? AND user_id = ? RETURNING prefs",
		[JSON.stringify(patch), endpoint, userId],
	);
	return r.results[0] ? parsePrefs(r.results[0].prefs) : null;
}

/**
 * Delete a subscription by endpoint, whoever holds it: only for
 * `webPush.sendToUser` when the push service itself reports it gone
 * (404/410). Returns whether a row was removed.
 */
export async function deleteSubscriptionByEndpoint(endpoint: string): Promise<boolean> {
	const result = await dbQuery("DELETE FROM push_subscriptions WHERE endpoint = ?", [endpoint]);
	return result.meta.changes > 0;
}

/**
 * The DELETE route ("turn off notifications" in this browser): only the
 * caller's own row (#566). The endpoint was treated as unguessable, but a
 * database export or a backup holds every one of them, and an endpoint alone
 * then let any account silence another user's browser. Returns whether a
 * row was removed.
 */
export async function deleteOwnSubscription(userId: string, endpoint: string): Promise<boolean> {
	const result = await dbQuery(
		"DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?",
		[endpoint, userId],
	);
	return result.meta.changes > 0;
}

/** Whether `userId` has at least one subscription — the frontend uses
 *  it (via GET /api/push/status) to render the toggle's initial state
 *  across devices. */
export async function userHasSubscription(userId: string): Promise<boolean> {
	const result = await dbQuery<{ n: number }>(
		"SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?",
		[userId],
	);
	return (result.results[0]?.n ?? 0) > 0;
}
