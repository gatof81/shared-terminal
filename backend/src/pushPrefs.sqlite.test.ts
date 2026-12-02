/**
 * pushPrefs.sqlite.test.ts — the notice kinds per subscription (#893 R-B) on
 * the real database: the column's default, the merge of a partial change,
 * owner scoping, and an account that takes the browser starting over.
 */

import type { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	getOwnPrefs,
	listSubscriptionsForUser,
	patchOwnPrefs,
	upsertSubscription,
} from "./pushSubscriptions.js";
import { openTestDb, type TestDb } from "./sqliteDb.testutil.js";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const EP = "https://fcm.googleapis.com/fcm/send/x";
const ALL = { question: true, uncertain: true, goal: true, session: true };

let t: TestDb;
let db: DatabaseSync;

beforeAll(async () => {
	t = await openTestDb();
	db = t.db;
	for (const [id, name] of [
		[A, "a"],
		[B, "b"],
	])
		db.prepare("INSERT INTO users (id, username, password_hash) VALUES (?, ?, 'x')").run(id, name);
	await upsertSubscription(A, { endpoint: EP, p256dh: "k", auth: "a" });
});
afterAll(async () => t.close());

describe("push prefs (#893 R-B)", () => {
	it("a new subscription takes every kind", async () => {
		expect(await getOwnPrefs(A, EP)).toEqual(ALL);
		expect((await listSubscriptionsForUser(A))[0]?.prefs).toEqual(ALL);
	});

	it("a change merges with what is stored; another account's endpoint is null", async () => {
		expect(await patchOwnPrefs(A, EP, { goal: false })).toEqual({ ...ALL, goal: false });
		expect(await patchOwnPrefs(A, EP, { session: false })).toEqual({
			...ALL,
			goal: false,
			session: false,
		});
		expect(await patchOwnPrefs(B, EP, { question: false })).toBeNull();
		expect(await getOwnPrefs(B, EP)).toBeNull();
		expect(await getOwnPrefs(A, EP)).toEqual({ ...ALL, goal: false, session: false });
	});

	it("re-subscribing keeps them; another account taking the browser starts from the defaults", async () => {
		await upsertSubscription(A, { endpoint: EP, p256dh: "k2", auth: "a2" });
		expect(await getOwnPrefs(A, EP)).toEqual({ ...ALL, goal: false, session: false });
		await upsertSubscription(B, { endpoint: EP, p256dh: "k3", auth: "a3" });
		expect(await getOwnPrefs(B, EP)).toEqual(ALL);
		expect(await getOwnPrefs(A, EP)).toBeNull();
	});
});
