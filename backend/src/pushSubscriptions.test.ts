import { beforeEach, describe, expect, it, vi } from "vitest";

const dbStubs = vi.hoisted(() => ({
	dbQuery: vi.fn(async () => ({
		results: [] as unknown[],
		success: true as const,
		meta: { changes: 0, duration: 0, last_row_id: 0 },
	})),
}));
vi.mock("./db.js", () => dbStubs);

import {
	deleteOwnSubscription,
	deleteSubscriptionByEndpoint,
	listSubscriptionsForUser,
	MAX_PUSH_SUBSCRIPTIONS_PER_USER,
	PushQuotaExceededError,
	upsertSubscription,
	userHasSubscription,
} from "./pushSubscriptions.js";

beforeEach(() => dbStubs.dbQuery.mockReset());

// Helper: queue the two cap-check reads (endpoint-exists, then count) that
// precede the INSERT for a NEW endpoint.
function queueCapChecks(endpointExists: boolean, count: number) {
	dbStubs.dbQuery.mockResolvedValueOnce({
		results: endpointExists ? [{ one: 1 }] : [],
		success: true,
		meta: { changes: 0, duration: 0, last_row_id: 0 },
	});
	if (!endpointExists) {
		dbStubs.dbQuery.mockResolvedValueOnce({
			results: [{ n: count }],
			success: true,
			meta: { changes: 0, duration: 0, last_row_id: 0 },
		});
	}
}

describe("upsertSubscription", () => {
	it("INSERTs with ON CONFLICT(endpoint) re-owning the row + refreshing keys", async () => {
		queueCapChecks(false, 0);
		dbStubs.dbQuery.mockResolvedValueOnce({
			results: [],
			success: true,
			meta: { changes: 1, duration: 0, last_row_id: 0 },
		});
		await upsertSubscription("u1", { endpoint: "https://a", p256dh: "k", auth: "a" });
		// The INSERT is the 3rd call (after the two cap checks).
		const [sql, params] = dbStubs.dbQuery.mock.calls[2]!;
		expect(sql).toMatch(/INSERT INTO push_subscriptions/);
		// The conflict target is the endpoint, and the update re-points user_id
		// (shared-device account switch) + refreshes both keys.
		expect(sql).toMatch(/ON CONFLICT\(endpoint\) DO UPDATE SET/);
		expect(sql).toMatch(/user_id = excluded\.user_id/);
		expect(sql).toMatch(/p256dh = excluded\.p256dh/);
		expect(sql).toMatch(/auth = excluded\.auth/);
		// params: id, user_id, endpoint, p256dh, auth
		expect((params as string[])[1]).toBe("u1");
		expect((params as string[]).slice(2)).toEqual(["https://a", "k", "a"]);
	});

	it("throws PushQuotaExceededError when a NEW endpoint would exceed the cap", async () => {
		queueCapChecks(false, MAX_PUSH_SUBSCRIPTIONS_PER_USER);
		await expect(
			upsertSubscription("u1", { endpoint: "https://new", p256dh: "k", auth: "a" }),
		).rejects.toBeInstanceOf(PushQuotaExceededError);
		// No INSERT fired — only the two cap-check reads ran.
		expect(dbStubs.dbQuery).toHaveBeenCalledTimes(2);
	});

	it("allows re-subscribing an EXISTING endpoint even at the cap (UPDATE path, no count check)", async () => {
		// Endpoint already exists → skip the count read entirely and upsert.
		queueCapChecks(true, 0);
		dbStubs.dbQuery.mockResolvedValueOnce({
			results: [],
			success: true,
			meta: { changes: 1, duration: 0, last_row_id: 0 },
		});
		await upsertSubscription("u1", { endpoint: "https://a", p256dh: "k2", auth: "a2" });
		// exists-check (1) + INSERT (2), NO count read.
		expect(dbStubs.dbQuery).toHaveBeenCalledTimes(2);
		expect(dbStubs.dbQuery.mock.calls[1]![0]).toMatch(/INSERT INTO push_subscriptions/);
	});
});

describe("listSubscriptionsForUser", () => {
	it("selects the endpoint + keys scoped to the user", async () => {
		dbStubs.dbQuery.mockResolvedValueOnce({
			results: [{ endpoint: "https://a", p256dh: "k", auth: "a", prefs: '{"goal":false}' }],
			success: true,
			meta: { changes: 0, duration: 0, last_row_id: 0 },
		});
		const subs = await listSubscriptionsForUser("u1");
		// The stored JSON comes back as the full set: a missing key is on.
		expect(subs).toEqual([
			{
				endpoint: "https://a",
				p256dh: "k",
				auth: "a",
				prefs: { question: true, uncertain: true, goal: false, session: true },
			},
		]);
		const [sql, params] = dbStubs.dbQuery.mock.calls[0]!;
		expect(sql).toMatch(
			/SELECT endpoint, p256dh, auth, prefs FROM push_subscriptions WHERE user_id = \?/,
		);
		expect(params).toEqual(["u1"]);
	});
});

describe("deleteSubscriptionByEndpoint", () => {
	it("deletes by endpoint and reports whether a row went", async () => {
		dbStubs.dbQuery.mockResolvedValueOnce({
			results: [],
			success: true,
			meta: { changes: 1, duration: 0, last_row_id: 0 },
		});
		expect(await deleteSubscriptionByEndpoint("https://a")).toBe(true);
		const [sql, params] = dbStubs.dbQuery.mock.calls[0]!;
		expect(sql).toMatch(/DELETE FROM push_subscriptions WHERE endpoint = \?/);
		expect(params).toEqual(["https://a"]);
	});

	it("returns false when nothing matched", async () => {
		dbStubs.dbQuery.mockResolvedValueOnce({
			results: [],
			success: true,
			meta: { changes: 0, duration: 0, last_row_id: 0 },
		});
		expect(await deleteSubscriptionByEndpoint("https://gone")).toBe(false);
	});
});

describe("userHasSubscription", () => {
	it("is true when the count is positive", async () => {
		dbStubs.dbQuery.mockResolvedValueOnce({
			results: [{ n: 2 }],
			success: true,
			meta: { changes: 0, duration: 0, last_row_id: 0 },
		});
		expect(await userHasSubscription("u1")).toBe(true);
	});

	it("is false when zero (and on an empty result set)", async () => {
		dbStubs.dbQuery.mockResolvedValueOnce({
			results: [{ n: 0 }],
			success: true,
			meta: { changes: 0, duration: 0, last_row_id: 0 },
		});
		expect(await userHasSubscription("u1")).toBe(false);
		dbStubs.dbQuery.mockResolvedValueOnce({
			results: [],
			success: true,
			meta: { changes: 0, duration: 0, last_row_id: 0 },
		});
		expect(await userHasSubscription("u1")).toBe(false);
	});
});

describe("deleteOwnSubscription (#566)", () => {
	it("deletes only the caller's row: the user is part of the WHERE", async () => {
		dbStubs.dbQuery.mockResolvedValueOnce({
			results: [],
			success: true,
			meta: { changes: 1, duration: 0, last_row_id: 0 },
		});
		expect(await deleteOwnSubscription("u1", "https://a")).toBe(true);
		const [sql, params] = dbStubs.dbQuery.mock.calls.at(-1) as unknown as [string, unknown[]];
		expect(sql).toMatch(/WHERE endpoint = \? AND user_id = \?/);
		expect(params).toEqual(["https://a", "u1"]);
	});
});
