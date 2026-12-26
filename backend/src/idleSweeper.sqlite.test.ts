/**
 * The idle sweeper's query on the real schema (#1477): an ACP agent's session is
 * never idle-stopped, even with an expired TTL stored; an ordinary one is.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openTestDb, type TestDb } from "./sqliteDb.testutil.js";

let testDb: TestDb;

beforeAll(async () => {
	testDb = await openTestDb();
	const { db } = testDb;
	db.prepare("INSERT INTO users (id, username, password_hash) VALUES ('u1', 'u1', 'x')").run();
	for (const sid of ["s-agent", "s-plain"]) {
		db.prepare(
			"INSERT INTO sessions (session_id, user_id, name, status, container_name) VALUES (?, 'u1', ?, 'running', ?)",
		).run(sid, sid, `c-${sid}`);
		db.prepare("INSERT INTO session_configs (session_id, idle_ttl_seconds) VALUES (?, 60)").run(
			sid,
		);
	}
	db.prepare(
		"INSERT INTO acp_agents (agent_id, session_id, owner_user_id, name, runtime) VALUES ('a1', 's-agent', 'u1', 'dev', 'rt')",
	).run();
});

afterAll(async () => {
	await testDb.close();
});

describe("IdleSweeper on the real schema", () => {
	it("an agent's session with an expired TTL is not stopped; an ordinary one is", async () => {
		const { IdleSweeper } = await import("./idleSweeper.js");
		let now = 1_000_000;
		const stopContainer = vi.fn(async (_sid: string) => {});
		const sweeper = new IdleSweeper({ stopContainer, now: () => now, sweepIntervalMs: 60_000 });
		sweeper.init(["s-agent", "s-plain"]);
		now += 61_000;
		await sweeper.runSweep();
		expect(stopContainer.mock.calls.map((c) => c[0])).toEqual(["s-plain"]);
	});
});
