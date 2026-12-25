/**
 * 8D·Q (#1413): the mechanical cases of plan-pruebas-8d.md §3 that the
 * implementation's own suites do not name — the caps' calendar day in the
 * person's zone (CP5, also the 23-hour day), 41 digests in a row (AP-M2, the
 * inherited root of riesgos-plan-8d.md H1), the header's reminders capped at
 * five (RC11), a project revoked between the arming and the hour (FL6) and the
 * personal space's v60 lock untouched by the switch (SW5). Same harness as
 * digest.sqlite.test.ts.
 */
import type http from "node:http";
import type { AddressInfo } from "node:net";
import type { DatabaseSync as DatabaseSyncT } from "node:sqlite";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openTestDb, type TestDb } from "../sqliteDb.testutil.js";
import { DIGEST_ACTIVATIONS_MAX } from "./digest.js";

vi.mock("../auth.js", async (orig) => {
	const real = (await orig()) as Record<string, unknown>;
	return {
		...real,
		requireAuth: (
			req: { headers: Record<string, string | undefined>; userId?: string },
			res: { status: (n: number) => { json: (b: unknown) => void } },
			next: () => void,
		) => {
			const u = req.headers["x-test-user"];
			if (!u) return void res.status(401).json({ error: "unauthenticated" });
			req.userId = u;
			next();
		},
	};
});

const OWNER = "u-owner";
const SPACE = "p-space";
const PA = "p-a";
const PB = "p-b";
const TZ = "America/Argentina/Buenos_Aires";
const MANAGER_ID = "e8d90000-0000-4000-8000-00000000a001";
const SID = "e8d90000-0000-4000-8000-000000000001";

let db: DatabaseSyncT;
let testDb: TestDb;
let server: http.Server;
let base = "";
let acp: import("./agents.js").AcpAgents;
let Digests: typeof import("./digest.js").Digests;

async function call(method: string, path: string, body?: unknown, agent?: string) {
	const res = await fetch(`${base}/api/acp${path}`, {
		method,
		headers: {
			"content-type": "application/json",
			...(agent ? { authorization: `Bearer ${agent}` } : { "x-test-user": OWNER }),
		},
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	const text = await res.text();
	let json: Record<string, unknown> = {};
	try {
		json = JSON.parse(text);
	} catch {}
	return { status: res.status, error: json.error, json };
}

const openDigest = () =>
	db.prepare("SELECT * FROM external_waits WHERE kind = 'digest' AND state = 'open'").get() as
		| Record<string, unknown>
		| undefined;
const toManager = () =>
	db.prepare("SELECT * FROM agent_messages WHERE to_id = 'manager' ORDER BY id").all() as Array<
		Record<string, unknown>
	>;
/** The open digest's hour moved to a minute ago (its rule kept): due now. */
function dueNow() {
	const w = openDigest();
	if (!w) throw new Error("no open digest");
	const ref = String(w.ref);
	const at = `${new Date(Date.now() - 60_000).toISOString().slice(0, 16)}Z`;
	db.prepare("UPDATE external_waits SET ref = ? WHERE id = ?").run(`${at}${ref.slice(17)}`, w.id);
	return Number(w.id);
}
/** Every authorised project's marker at the current bound: nothing new since. */
function markersNow() {
	const max = (t: string) =>
		Number((db.prepare(`SELECT COALESCE(MAX(id), 0) AS n FROM ${t}`).get() as { n: number }).n);
	const c = `te=${max("task_events")};we=${max("external_wait_events")};sf=${max("shared_files")};t=${new Date().toISOString()}`;
	db.prepare("UPDATE manager_projects SET cursor = ?, cursor_at = ? WHERE owner_user_id = ?").run(
		c,
		new Date().toISOString(),
		OWNER,
	);
}
const round = () => new Digests(acp).round();
/** A wall time in the profile's zone, `ms` from now. */
const hhmmIn = (ms: number) =>
	new Intl.DateTimeFormat("en-GB", {
		timeZone: TZ,
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	}).format(Date.now() + ms);
/**
 * The quiet window moved off the clock (written past the profile's validation):
 * every case runs at whatever hour the suite does, never inside 22–08 by chance.
 */
const quietAway = () =>
	db
		.prepare("UPDATE manager_profile SET quiet_from = ?, quiet_to = ? WHERE owner_user_id = ?")
		.run(hhmmIn(3 * 3_600_000), hhmmIn(4 * 3_600_000), OWNER);
beforeAll(async () => {
	vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
	testDb = await openTestDb();
	db = testDb.db;
	db.prepare("INSERT INTO users (id, username, password_hash) VALUES (?, 'owner', 'x')").run(OWNER);
	db.prepare(
		"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, 'manager', 'st-e8d9manager', 'running')",
	).run(SID, OWNER);
	db.prepare(
		"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash, kind) VALUES (?, ?, 'Personal', 'c-space', 'h', 'personal')",
	).run(SPACE, OWNER);
	for (const [pid, name] of [
		[PA, "Proyecto A"],
		[PB, "Proyecto B"],
	])
		db.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES (?, ?, ?, ?, 'h')",
		).run(pid, OWNER, name, `c-${pid}`);
	db.prepare(
		"INSERT INTO acp_agents (agent_id, session_id, owner_user_id, name, runtime, project_id, profile) VALUES (?, ?, ?, 'manager', 'claude-code', ?, 'manager')",
	).run(MANAGER_ID, SID, OWNER, SPACE);
	for (const pid of [PA, PB])
		db.prepare("INSERT INTO manager_projects (owner_user_id, project_id) VALUES (?, ?)").run(
			OWNER,
			pid,
		);
	const { AcpAgents, acpConfigFromEnv } = await import("./agents.js");
	({ Digests } = await import("./digest.js"));
	const { buildAcpRouter } = await import("../routes/acp.js");
	acp = new AcpAgents(acpConfigFromEnv("/nonexistent", 3001), {} as never);
	const app = express();
	app.use("/api/acp", buildAcpRouter(acp, {} as never));
	server = app.listen(0);
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
	server?.close();
	await testDb?.close();
	vi.unstubAllEnvs();
});

beforeEach(async () => {
	for (const t of ["agent_messages", "external_waits", "automation_stop", "manager_profile"])
		db.prepare(`DELETE FROM ${t}`).run();
	db.prepare("UPDATE sessions SET status = 'running'").run();
	db.prepare("UPDATE manager_projects SET cursor = NULL, cursor_at = NULL").run();
	// Saved through the route: the save itself arms the digest.
	expect(
		(
			await call("PUT", "/manager/profile", {
				proactive: true,
				digestOn: true,
				digestTime: "08:00",
				timezone: TZ,
				digestCover: "Lo que me espera",
			})
		).status,
	).toBe(200);
	quietAway();
});

const managerRow = () =>
	db.prepare("SELECT * FROM acp_agents WHERE agent_id = ?").get(MANAGER_ID) as never;
/** `n` scheduled digest activations to the Manager, created at `iso`. */
function activationsAt(iso: string, n: number) {
	for (let i = 0; i < n; i++)
		db.prepare(
			"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id, wait_json, created_at) VALUES (?, 'system', 'manager', 'request', 'x', 'done', ?, '{\"kind\":\"digest\",\"trigger\":\"scheduled\"}', ?)",
		).run(OWNER, SPACE, iso);
}
const todayAt = (iso: string, timezone: string) =>
	new Digests(acp, () => Date.parse(iso)).today(managerRow(), { timezone } as never);

describe("CP5 the caps' day is the person's calendar day, from the base", () => {
	it("Buenos Aires: six at 23:50 local still count at 23:59; at 00:00 local they are yesterday's, not 24 h later", async () => {
		// 23:50 local on 24-12 = 02:50Z on 25-12 (−03:00).
		activationsAt("2026-12-25T02:50:00.000Z", DIGEST_ACTIVATIONS_MAX);
		const tz = "America/Argentina/Buenos_Aires";
		expect((await todayAt("2026-12-25T02:59:00.000Z", tz)).activations).toBe(6);
		// A new Digests per call is a new process: the count is the base's.
		expect((await todayAt("2026-12-25T02:59:59.000Z", tz)).activations).toBe(6);
		expect((await todayAt("2026-12-25T03:00:00.000Z", tz)).activations).toBe(0);
		// The person's 25-12 from 00:00 local; UTC's 25-12 began 3 h earlier and does not count.
		activationsAt("2026-12-25T03:00:00.000Z", 1);
		expect((await todayAt("2026-12-25T12:00:00.000Z", tz)).activations).toBe(1);
	});

	it("New York on 14-03-2027 (a 23-hour day): 00:30 local counts until 23:59 local; 00:00 of the 15th starts empty", async () => {
		const tz = "America/New_York";
		// 00:30 EST on 14-03 = 05:30Z; the jump is at 02:00 local (07:00Z).
		activationsAt("2027-03-14T05:30:00.000Z", DIGEST_ACTIVATIONS_MAX);
		// 23:59 EDT on 14-03 = 03:59Z on 15-03.
		expect((await todayAt("2027-03-15T03:59:00.000Z", tz)).activations).toBe(6);
		// 00:00 EDT on 15-03 = 04:00Z: 22 h 30 min after the first one.
		expect((await todayAt("2027-03-15T04:00:00.000Z", tz)).activations).toBe(0);
	});

	it("the tokens follow the same day; a message of the person never sums", async () => {
		const tz = "America/Argentina/Buenos_Aires";
		db.prepare(
			"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id, usage_json, created_at) VALUES (?, 'system', 'manager', 'request', 'x', 'done', ?, ?, '2026-12-25T02:50:00.000Z')",
		).run(OWNER, SPACE, JSON.stringify([{ usage: { totalTokens: 1_500_000 } }]));
		db.prepare(
			"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id, usage_json, created_at) VALUES (?, 'owner', 'manager', 'request', 'x', 'done', ?, ?, '2026-12-25T02:51:00.000Z')",
		).run(OWNER, SPACE, JSON.stringify([{ usage: { totalTokens: 900_000 } }]));
		expect((await todayAt("2026-12-25T02:59:00.000Z", tz)).tokens).toBe(1_500_000);
		expect((await todayAt("2026-12-25T03:00:00.000Z", tz)).tokens).toBe(0);
	});
});

describe("AP-M2 41 digests in a row: none held by the chain (H1)", () => {
	it("each one is its own root and the 41st is delivered", async () => {
		const ids: number[] = [];
		for (let i = 0; i < 41; i++) {
			markersNow();
			await call("POST", "/tasks", { projectId: PA, title: `Novedad ${i}` });
			dueNow();
			await round();
			const last = toManager().at(-1) as Record<string, unknown>;
			expect(last, `digest ${i + 1}`).toBeDefined();
			expect(JSON.parse(String(last.wait_json))).toMatchObject({
				kind: "digest",
				trigger: "scheduled",
			});
			ids.push(Number(last.id));
			// Its turn done, and moved to another day: the daily cap is CP5's matter.
			db.prepare(
				"UPDATE agent_messages SET state = 'done', created_at = '2026-01-01T00:00:00.000Z' WHERE id = ?",
			).run(last.id);
		}
		expect(new Set(ids).size).toBe(41);
		const rows = db
			.prepare(`SELECT root_id, state FROM agent_messages WHERE id IN (${ids.join(",")})`)
			.all() as Array<{ root_id: unknown; state: string }>;
		expect(rows.every((r) => r.root_id === null && r.state === "done")).toBe(true);
		expect(
			db
				.prepare(
					"SELECT COUNT(*) AS n FROM agent_messages WHERE to_id = 'manager' AND state = 'held'",
				)
				.get(),
		).toEqual({ n: 0 });
	}, 60_000);
});

describe("RC11 the header names at most five reminders, the newest, once", () => {
	it("seven delivered in the topic: the next turn hears of five; the turn after it, of none", async () => {
		const topic = "e8d9-topic-1";
		db.prepare(
			"INSERT INTO conversations (id, owner_user_id, project_id, title, client_request_id, request_hash) VALUES (?, ?, ?, 'Tema', 'c-e8d9-topic', 'h')",
		).run(topic, OWNER, SPACE);
		for (let i = 1; i <= 7; i++)
			db.prepare(
				"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, project_id, conversation_id, wait_id, wait_json, result_text) VALUES (?, 'system', 'manager', 'request', 'r', 'done', 0, ?, ?, ?, ?, ?)",
			).run(
				OWNER,
				SPACE,
				topic,
				1000 + i,
				JSON.stringify({ kind: "at", dueAt: `2026-12-25T1${i}:00:00.000Z` }),
				`Recordatorio ${i}`,
			);
		/** A message of the person in the topic, taken by the runner (attempts 1). */
		const personTurn = () =>
			db
				.prepare(
					"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, profile_attempt, project_id, conversation_id) VALUES (?, 'owner', 'manager', 'request', 'mañana', 'running', 1, 1, ?, ?) RETURNING *",
				)
				.get(OWNER, SPACE, topic) as never;
		const { Reminders } = await import("./reminders.js");
		const first = personTurn();
		const seen = await new Reminders(acp).unseenIn(managerRow(), first);
		expect(seen.map((s) => s.text)).toEqual([
			"Recordatorio 3",
			"Recordatorio 4",
			"Recordatorio 5",
			"Recordatorio 6",
			"Recordatorio 7",
		]);
		db.prepare("UPDATE agent_messages SET state = 'done' WHERE id = ?").run(
			(first as { id: number }).id,
		);
		expect(await new Reminders(acp).unseenIn(managerRow(), personTurn())).toEqual([]);
	});
});

describe("FL6 a project revoked between the arming and the hour", () => {
	it("its news is not named: the digest reads only what is still authorised", async () => {
		markersNow();
		await call("POST", "/tasks", { projectId: PB, title: "Solo en B" });
		expect((await call("PUT", "/manager/projects", { projectIds: [PA] })).status).toBe(200);
		dueNow();
		await round();
		const sent = toManager();
		for (const m of sent) {
			expect(String(m.body)).not.toContain("Proyecto B");
			expect(String(m.wait_json)).not.toContain("Proyecto B");
		}
		// Restored for the other cases.
		expect((await call("PUT", "/manager/projects", { projectIds: [PA, PB] })).status).toBe(200);
	});
});

describe("SW5 the switch is its own branch", () => {
	it("turned on, the personal space keeps automation and continuation off (v60's lock)", async () => {
		expect(
			db.prepare("SELECT automation, continuation FROM projects WHERE project_id = ?").get(SPACE),
		).toEqual({ automation: "off", continuation: "off" });
		expect((await call("PUT", "/manager/profile", { proactive: true })).status).toBe(200);
		expect(
			db.prepare("SELECT automation, continuation FROM projects WHERE project_id = ?").get(SPACE),
		).toEqual({ automation: "off", continuation: "off" });
	});
});
