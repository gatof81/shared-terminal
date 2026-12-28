/**
 * 8D·2 (#1408): the Manager's reminders — the declaration only in a turn of
 * the person's message (rule 3, against the API itself), the delivery without
 * a turn (rule 5), the quiet window (rule 9, amendment 4), the switch
 * (amendment 7) and the person's routes.
 */
import type http from "node:http";
import type { AddressInfo } from "node:net";
import type { DatabaseSync as DatabaseSyncT } from "node:sqlite";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openTestDb, type TestDb } from "../sqliteDb.testutil.js";
import { quietAwayWindow } from "./quietAway.testutil.js";
import { dueAt, instantOf, localText } from "./reminders.js";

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
const OTHER = "u-other";
const SPACE = "p-space";
const PA = "p-a";
const TZ = "America/Argentina/Buenos_Aires";
const MANAGER_ID = "e8d00000-0000-4000-8000-00000000a001";
const SID = "e8d00000-0000-4000-8000-000000000001";

let db: DatabaseSyncT;
let testDb: TestDb;
let server: http.Server;
let base = "";
let acp: import("./agents.js").AcpAgents;
let Reminders: typeof import("./reminders.js").Reminders;
let conversation = "";
let devId = "";

/** A turn of the Manager in the topic, as its claim leaves it; `from` and `waitId` say who opened it. */
function run(from = "owner", waitId: number | null = null): number {
	return Number(
		db
			.prepare(
				"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, profile_attempt, started_at, slot, project_id, conversation_id, wait_id) VALUES (?, ?, 'manager', 'request', '(e8d)', 'running', 1, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 4, ?, ?, ?)",
			)
			.run(OWNER, from, SPACE, conversation, waitId).lastInsertRowid,
	);
}
const end = (id: number) =>
	db.prepare("UPDATE agent_messages SET state = 'done' WHERE id = ?").run(id);

async function call(
	method: string,
	path: string,
	{ body, agent, user = OWNER }: { body?: unknown; agent?: string; user?: string } = {},
) {
	const res = await fetch(`${base}/api/acp${path}`, {
		method,
		headers: {
			"content-type": "application/json",
			...(agent ? { authorization: `Bearer ${agent}` } : { "x-test-user": user }),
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
const managerToken = () => acp.tokenFor(MANAGER_ID, `c:${conversation}`);
const declare = (body: unknown, token = managerToken()) =>
	call("POST", "/manager/reminders", { agent: token, body });
const reminders = () =>
	db.prepare("SELECT * FROM external_waits WHERE kind = 'at' ORDER BY id").all() as Array<
		Record<string, unknown>
	>;
const setProfile = (patch: Record<string, unknown>) => acp.setManagerProfile(OWNER, patch);
/** A future instant at a local wall time (days from today), as the declaration takes it. */
const localAt = (days: number, hhmm: string) => {
	const d = new Date(Date.now() + days * 86_400_000);
	const day = new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(d);
	return `${day}T${hhmm}`;
};

/**
 * The quiet window moved off the clock (written past the profile's
 * validation): a delivery runs at whatever hour the suite does, never
 * inside 22–08 by chance, and the window never covers the clock or the
 * hours the cases aim at (#1435).
 */
const quietAway = () => {
	db.prepare("UPDATE manager_profile SET quiet_from = ?, quiet_to = ? WHERE owner_user_id = ?").run(
		...quietAwayWindow(TZ),
		OWNER,
	);
};

beforeAll(async () => {
	vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
	testDb = await openTestDb();
	db = testDb.db;
	for (const u of [OWNER, OTHER])
		db.prepare("INSERT INTO users (id, username, password_hash) VALUES (?, ?, 'x')").run(u, u);
	db.prepare(
		"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, 'manager', 'st-e8dmanager', 'running')",
	).run(SID, OWNER);
	db.prepare(
		"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES ('e8d00000-0000-4000-8000-000000000002', ?, 'dev', 'st-e8ddev', 'running')",
	).run(OWNER);
	db.prepare(
		"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash, kind) VALUES (?, ?, 'Personal', 'c-space', 'h', 'personal')",
	).run(SPACE, OWNER);
	db.prepare(
		"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES (?, ?, 'Proyecto A', 'c-pa', 'h')",
	).run(PA, OWNER);
	db.prepare(
		"INSERT INTO acp_agents (agent_id, session_id, owner_user_id, name, runtime, project_id, profile) VALUES (?, ?, ?, 'manager', 'claude-code', ?, 'manager')",
	).run(MANAGER_ID, SID, OWNER, SPACE);

	const { AcpAgents, acpConfigFromEnv } = await import("./agents.js");
	({ Reminders } = await import("./reminders.js"));
	const { buildAcpRouter } = await import("../routes/acp.js");
	const { acpRouterDeps } = await import("../routes/acpRouter.testutil.js");
	acp = new AcpAgents(acpConfigFromEnv("/nonexistent", 3001), {} as never);
	devId = (
		await acp.create("e8d00000-0000-4000-8000-000000000002", OWNER, "dev", { projectId: PA })
	).agent_id;
	const app = express();
	app.use("/api/acp", buildAcpRouter(acpRouterDeps(acp, {} as never)));
	server = app.listen(0);
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	const topic = await call("POST", "/conversations", {
		body: {
			projectId: SPACE,
			title: "Proveedores",
			clientRequestId: "c0000000-0000-4000-8000-0000000e8d01",
		},
	});
	conversation = String(topic.json.id);
	expect(
		(
			await call("POST", `/projects/${PA}/secrets`, {
				body: { name: "CLAVE", value: "s3cr3t-valor-largo" },
			})
		).status,
	).toBeLessThan(300);
});

afterAll(async () => {
	server?.close();
	await testDb?.close();
	vi.unstubAllEnvs();
});

beforeEach(async () => {
	db.prepare("DELETE FROM agent_messages").run();
	db.prepare("DELETE FROM external_waits").run();
	db.prepare("DELETE FROM automation_stop").run();
	db.prepare("DELETE FROM manager_profile").run();
	db.prepare("UPDATE sessions SET status = 'running'").run();
	await setProfile({ proactive: true, timezone: TZ });
});

describe("time (pure)", () => {
	it("local in the profile's zone, Z in UTC; not a date or another shape → null", () => {
		expect(new Date(instantOf("2026-12-26T09:00", TZ) as number).toISOString()).toBe(
			"2026-12-26T12:00:00.000Z",
		);
		expect(new Date(instantOf("2026-12-26T09:00Z", TZ) as number).toISOString()).toBe(
			"2026-12-26T09:00:00.000Z",
		);
		// The gap (amendment 5): Madrid's 02:30 on the change day is 03:30.
		expect(new Date(instantOf("2027-03-28T02:30", "Europe/Madrid") as number).toISOString()).toBe(
			"2027-03-28T01:30:00.000Z",
		);
		for (const bad of [
			"2026-02-30T09:00",
			"2026-12-26 09:00",
			"2026-12-26T9:00",
			"mañana",
			3,
			null,
		])
			expect(instantOf(bad, TZ), String(bad)).toBeNull();
	});

	it("inside the quiet window it is due at its end (amendment 4); outside, at its hour", () => {
		const p = { quietFrom: "22:00", quietTo: "08:00", timezone: TZ };
		const at23 = instantOf("2026-12-26T23:00", TZ) as number;
		expect(new Date(dueAt(at23, p)).toISOString()).toBe("2026-12-27T11:00:00.000Z");
		expect(localText(dueAt(at23, p), TZ)).toBe("dom 27-12, 08:00");
		const at09 = instantOf("2026-12-26T09:00", TZ) as number;
		expect(dueAt(at09, p)).toBe(at09);
	});
});

describe("declaration (rule 3, against the API)", () => {
	it("in a turn of the person's message: written, with its hour, text, message and the +7 days", async () => {
		const m = run();
		const at = localAt(2, "09:00");
		const r = await declare({ at, text: "Decidir lo del proveedor" });
		expect(r.status).toBe(201);
		expect(r.json).toMatchObject({
			text: "Decidir lo del proveedor",
			quiet: false,
			timezone: TZ,
			state: "open",
			done: false,
			conversationId: conversation,
			messageId: m,
			existing: false,
		});
		expect(r.json.local).toMatch(/^(lun|mar|mié|jue|vie|sáb|dom) \d\d-\d\d, 09:00$/);
		const [w] = reminders();
		expect(w).toMatchObject({
			kind: "at",
			agent: "manager",
			project_id: SPACE,
			conversation_id: conversation,
			message_id: m,
			root_id: m,
			label: "Decidir lo del proveedor",
			state: "open",
		});
		const instant = Date.parse(String(r.json.at));
		expect(Date.parse(String(w.expires_at)) - instant).toBe(7 * 86_400_000);
		expect(String(w.ref)).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\dZ\/[0-9a-f]{8}$/);
		// The same again (a retried command): the same row, 200.
		const again = await declare({ at, text: "Decidir lo del proveedor" });
		expect(again).toMatchObject({ status: 200, json: { id: r.json.id, existing: true } });
		expect(reminders()).toHaveLength(1);
		// Retried after it already rang (review bot): the delivered one, not a second.
		db.prepare("UPDATE external_waits SET state = 'met', delivery = 'delivered' WHERE id = ?").run(
			r.json.id,
		);
		expect(await declare({ at, text: "Decidir lo del proveedor" })).toMatchObject({
			status: 200,
			json: { id: r.json.id, existing: true, state: "met" },
		});
		expect(reminders()).toHaveLength(1);
		end(m);
		// The person asking again, in a later message: a new reminder.
		const m2 = run();
		expect((await declare({ at, text: "Decidir lo del proveedor" })).status).toBe(201);
		expect(reminders()).toHaveLength(2);
		end(m2);
	});

	it("a turn opened by Shared Terminal — a wait's delivery, or any system message — declares nothing, though its root is the person's", async () => {
		const person = run();
		end(person);
		for (const [from, waitId] of [
			["system", 999],
			["system", null],
			["owner", 999],
		] as const) {
			const m = run(from, waitId);
			db.prepare("UPDATE agent_messages SET root_id = ? WHERE id = ?").run(person, m);
			expect(
				await declare({ at: localAt(2, "09:00"), text: "x" }),
				`${from}/${waitId}`,
			).toMatchObject({
				status: 403,
				error: "owner-message-required",
			});
			end(m);
		}
		expect(reminders()).toEqual([]);
	});

	it("only the Manager's session credential, while a message runs: an agent, the person, a finished turn", async () => {
		const m = run();
		const devRun = Number(
			db
				.prepare(
					"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, started_at, slot, project_id) VALUES (?, 'owner', 'dev', 'request', 'x', 'running', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 1, ?)",
				)
				.run(OWNER, PA).lastInsertRowid,
		);
		const body = { at: localAt(2, "09:00"), text: "x" };
		expect(await declare(body, acp.tokenFor(devId, "c:"))).toMatchObject({
			status: 403,
			error: "manager-only",
		});
		expect(await call("POST", "/manager/reminders", { body })).toMatchObject({
			status: 403,
			error: "manager-only",
		});
		expect(await declare(body, acp.tokenFor(MANAGER_ID))).toMatchObject({
			status: 403,
			error: "session-credential-required",
		});
		end(m);
		end(devRun);
		expect(await declare(body)).toMatchObject({ status: 409, error: "execution-ended" });
		expect(reminders()).toEqual([]);
	});

	it("the switch off: refused with its own code (amendment 7), nothing written", async () => {
		await setProfile({ proactive: false });
		const m = run();
		expect(await declare({ at: localAt(2, "09:00"), text: "x" })).toMatchObject({
			status: 409,
			error: "proactive-off",
		});
		expect(reminders()).toEqual([]);
		end(m);
	});

	it("refuses a bad or past hour and a bad text; the text is redacted", async () => {
		const m = run();
		const cases: Array<[unknown, string]> = [
			[{ at: "mañana", text: "x" }, "bad-at"],
			[{ at: "2020-01-01T09:00", text: "x" }, "at-past"],
			[{ at: "2099-01-01T09:00", text: "x" }, "at-too-far"],
			[{ at: localAt(2, "09:00"), text: "" }, "bad-reminder-text"],
			[{ at: localAt(2, "09:00"), text: "a\nb" }, "bad-reminder-text"],
			[{ at: localAt(2, "09:00"), text: "x".repeat(201) }, "bad-reminder-text"],
			[{ at: localAt(2, "09:00") }, "bad-reminder-text"],
		];
		for (const [body, error] of cases)
			expect(await declare(body), JSON.stringify(body)).toMatchObject({ status: 400, error });
		const r = await declare({ at: localAt(2, "09:00"), text: "Rotar s3cr3t-valor-largo" });
		expect(r.status).toBe(201);
		expect(JSON.stringify(reminders())).not.toContain("s3cr3t-valor-largo");
		expect(r.json.text).not.toContain("s3cr3t-valor-largo");
		end(m);
	});

	it("at most 3 per message and 30 open", async () => {
		const m = run();
		for (let i = 0; i < 3; i++)
			expect((await declare({ at: localAt(2, "09:00"), text: `r${i}` })).status).toBe(201);
		expect(await declare({ at: localAt(2, "09:00"), text: "r4" })).toMatchObject({
			status: 409,
			error: "too-many-reminders",
			json: { scope: "message", max: 3 },
		});
		end(m);
		for (let i = 3; i < 30; i++)
			db.prepare(
				"INSERT INTO external_waits (owner_user_id, project_id, agent_id, agent, kind, ref, expires_at, label) VALUES (?, ?, ?, 'manager', 'at', ?, '2099-01-01T00:00:00.000Z', 'x')",
			).run(OWNER, SPACE, MANAGER_ID, `2098-01-01T09:00Z/${String(i).padStart(8, "0")}`);
		const m2 = run();
		expect(await declare({ at: localAt(2, "09:00"), text: "r31" })).toMatchObject({
			status: 409,
			json: { scope: "open", max: 30 },
		});
		end(m2);
	});

	it("inside the quiet window: answered with the hour it really arrives", async () => {
		const m = run();
		const r = await declare({ at: localAt(2, "23:00"), text: "x" });
		expect(r.json).toMatchObject({ quiet: true });
		expect(r.json.local).toMatch(/ 08:00$/);
		expect(Date.parse(String(r.json.dueAt)) - Date.parse(String(r.json.at))).toBe(9 * 3_600_000);
		end(m);
	});
});

describe("delivery without a turn (rule 5)", () => {
	/** A reminder declared through the API, its hour `ms` ago (moved after the fact). */
	async function due(agoMs: number, text = "Llamar al contador") {
		const m = run();
		const r = await declare({ at: localAt(2, "12:00"), text });
		end(m);
		const at = new Date(Date.now() - agoMs);
		const ref = `${at.toISOString().slice(0, 16)}Z${String(reminders().at(-1)?.ref).slice(17)}`;
		db.prepare("UPDATE external_waits SET ref = ? WHERE id = ?").run(ref, r.json.id);
		return Number(r.json.id);
	}
	beforeEach(quietAway);
	/** A clock at noon local, so the quiet window (22–08) is never in the way unless asked. */
	const noon = () => instantOf(localAt(0, "12:00"), TZ) as number;

	it("writes the message with the person's text in its topic, done: nothing to claim, no session needed", async () => {
		db.prepare("UPDATE sessions SET status = 'terminated'").run();
		const id = await due(60_000);
		const r = new Reminders(acp, () => Date.now());
		// Not yet due under a clock before its hour.
		expect(await new Reminders(acp, () => Date.now() - 3_600_000).deliverDue()).toEqual([]);
		const out = await r.deliverDue();
		expect(out).toHaveLength(1);
		const msg = db.prepare("SELECT * FROM agent_messages WHERE wait_id = ?").get(id) as Record<
			string,
			unknown
		>;
		expect(msg).toMatchObject({
			from_id: "system",
			to_id: "manager",
			kind: "request",
			state: "done",
			attempts: 0,
			result_text: "Llamar al contador",
			conversation_id: conversation,
			project_id: SPACE,
			root_id: null,
		});
		expect(JSON.parse(String(msg.wait_json))).toMatchObject({
			kind: "at",
			text: "Llamar al contador",
			late: false,
		});
		expect(reminders()[0]).toMatchObject({
			state: "met",
			delivery: "delivered",
			delivered_message_id: msg.id,
		});
		// No second message, and nothing pending for the Manager (no turn).
		expect(await r.deliverDue()).toEqual([]);
		expect(
			db
				.prepare("SELECT COUNT(*) AS n FROM agent_messages WHERE state IN ('pending', 'running')")
				.get(),
		).toEqual({ n: 0 });
	});

	it("a round cut after the message finds it again by its client id: one message", async () => {
		const id = await due(60_000);
		const [w] = reminders();
		await acp.writeDone({
			ownerUserId: OWNER,
			manager: "manager",
			projectId: SPACE,
			conversationId: conversation,
			waitId: id,
			clientId: `reminder:${id}:${w.ref}`,
			text: "Llamar al contador",
			waitJson: "{}",
		});
		await new Reminders(acp).deliverDue();
		expect(
			db.prepare("SELECT COUNT(*) AS n FROM agent_messages WHERE wait_id = ?").get(id),
		).toEqual({ n: 1 });
		expect(reminders()[0]).toMatchObject({ state: "met", delivery: "delivered" });
	});

	it("the switch off: it waits; turned on, it arrives marked late", async () => {
		await due(3_600_000);
		await setProfile({ proactive: false });
		expect(await new Reminders(acp).deliverDue()).toEqual([]);
		expect(reminders()[0]).toMatchObject({ state: "open" });
		await setProfile({ proactive: true });
		const [d] = await new Reminders(acp).deliverDue();
		expect(d.late).toBe(true);
		expect(JSON.parse(String(d.message.wait_json))).toMatchObject({ late: true });
	});

	it("the quiet window holds it until its end; the server-wide stop holds it too", async () => {
		await due(60_000);
		await setProfile({ quietFrom: "00:00", quietTo: "23:59", digestTime: "23:59" });
		expect(await new Reminders(acp, noon).deliverDue()).toEqual([]);
		quietAway();
		db.prepare("INSERT INTO automation_stop (id, stopped_by) VALUES (1, ?)").run(OWNER);
		expect(await new Reminders(acp).deliverDue()).toEqual([]);
		db.prepare("DELETE FROM automation_stop").run();
		expect(await new Reminders(acp).deliverDue()).toHaveLength(1);
	});

	it("this backend does not expire a reminder past its 7 days: the reader's round delivers it, late", async () => {
		const id = await due(8 * 86_400_000);
		db.prepare(
			"UPDATE external_waits SET expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?",
		).run(id);
		const { WaitReader } = await import("./externalWaits.js");
		await new WaitReader(acp, (async () => new Response("{}", { status: 500 })) as never).tick();
		expect(reminders()[0]).toMatchObject({ state: "met", delivery: "delivered" });
		const msg = db.prepare("SELECT wait_json FROM agent_messages WHERE wait_id = ?").get(id) as {
			wait_json: string;
		};
		expect(JSON.parse(msg.wait_json)).toMatchObject({ late: true });
	});
});

describe("the Manager's side after the declaration (architect's review of #1400)", () => {
	beforeEach(quietAway);
	async function declared() {
		const m = run();
		const r = await declare({ at: localAt(2, "09:00"), text: "Pagar la luz" });
		end(m);
		return Number(r.json.id);
	}
	const cancelAs = (id: number) =>
		call("POST", `/waits/${id}/cancel`, { agent: managerToken(), body: {} });

	it("cancels a reminder only in a turn of the person's message; a digest never", async () => {
		const id = await declared();
		for (const [from, waitId] of [
			["system", 999],
			["system", null],
			["owner", 999],
		] as const) {
			const m = run(from, waitId);
			expect(await cancelAs(id), `${from}/${waitId}`).toMatchObject({
				status: 403,
				error: "owner-message-required",
			});
			end(m);
		}
		expect(reminders()[0]).toMatchObject({ state: "open" });
		const m = run();
		expect((await cancelAs(id)).json).toMatchObject({
			state: "cancelled",
			reason: "cancelled-by-agent",
		});
		const digest = Number(
			db
				.prepare(
					"INSERT INTO external_waits (owner_user_id, project_id, agent_id, agent, kind, ref, expires_at) VALUES (?, ?, ?, 'manager', 'digest', 'x@08:00/1234567/UTC', '2099-01-01T00:00:00.000Z')",
				)
				.run(OWNER, SPACE, MANAGER_ID).lastInsertRowid,
		);
		expect(await cancelAs(digest)).toMatchObject({ status: 403, error: "owner-only" });
		expect(db.prepare("SELECT state FROM external_waits WHERE id = ?").get(digest)).toEqual({
			state: "open",
		});
		end(m);
	});

	it("the next turn in that topic is told of a reminder delivered there, once", async () => {
		const id = await declared();
		db.prepare("UPDATE external_waits SET ref = ? WHERE id = ?").run(
			`${new Date(Date.now() - 60_000).toISOString().slice(0, 16)}Z${String(reminders()[0].ref).slice(17)}`,
			id,
		);
		await new Reminders(acp).deliverDue();
		const agent = (await acp.byName(OWNER, "manager")) as import("./agents.js").AgentRow;
		const msgOf = (mid: number) =>
			db
				.prepare("SELECT * FROM agent_messages WHERE id = ?")
				.get(mid) as import("./agents.js").MessageRow;
		const r = new Reminders(acp);
		// The person answers «mañana» in the topic: its turn hears of the reminder.
		const next = run();
		const seen = await r.unseenIn(agent, msgOf(next));
		expect(seen).toEqual([
			{ text: "Pagar la luz", local: expect.stringMatching(/, 09:00$|, \d\d:\d\d$/) },
		]);
		end(next);
		// The turn after it: already told.
		const after = run();
		expect(await r.unseenIn(agent, msgOf(after))).toEqual([]);
		end(after);
		// Another topic, or another agent: nothing.
		const dev = (await acp.byName(OWNER, "dev")) as import("./agents.js").AgentRow;
		expect(await r.unseenIn(dev, msgOf(after))).toEqual([]);
	});
});

describe("the push (8D·4: rule 8, adenda §3)", () => {
	beforeEach(quietAway);
	/** Push notices as startAcpPush sends them, from the real events. */
	async function pushes(run: () => Promise<unknown>) {
		const { startAcpPush } = await import("./push.js");
		const sent: Array<{ title: string; body: string; kind?: string; url?: string }> = [];
		const stop = startAcpPush(acp, async (_u, p) => void sent.push(p));
		try {
			await run();
			for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5));
		} finally {
			stop();
		}
		return sent;
	}
	async function dueAgo(agoMs: number, text: string) {
		const m = run();
		const r = await declare({ at: localAt(2, "12:00"), text });
		end(m);
		const w = reminders().find((x) => x.id === r.json.id) as Record<string, unknown>;
		const at = new Date(Date.now() - agoMs).toISOString().slice(0, 16);
		db.prepare("UPDATE external_waits SET ref = ? WHERE id = ?").run(
			`${at}Z${String(w.ref).slice(17)}`,
			w.id,
		);
		return Number(w.id);
	}

	it("on time: «‹Nombre› · Recordatorio» with the person's text, to its topic; once, also across a restart", async () => {
		await setProfile({ displayName: "Ada" });
		await dueAgo(60_000, "Pagar la luz");
		const sent = await pushes(() => new Reminders(acp).deliverDue());
		expect(sent).toEqual([
			{
				title: "Ada · Recordatorio",
				body: "Pagar la luz",
				kind: "reminder",
				url: `#/projects/${SPACE}/c/${conversation}`,
				tag: expect.stringMatching(/^acp-reminder-\d+$/),
			},
		]);
		// The same delivery's event again, in a new process (a restart): nothing.
		const [w] = reminders();
		const again = await pushes(async () =>
			acp.emit(OWNER, {
				type: "reminders-delivered",
				reminders: [
					{
						waitId: Number(w.id),
						messageId: Number(w.delivered_message_id),
						text: "Pagar la luz",
						dueAt: "",
						late: false,
						projectId: SPACE,
						conversationId: conversation,
					},
				],
			}),
		);
		expect(again).toEqual([]);
		expect(reminders()[0].notified_at).toBeTruthy();
	});

	it("late: «Recordatorio atrasado» · «‹texto› · era para el ‹día›»; several together: one «N recordatorios»", async () => {
		await dueAgo(3_600_000, "Llamar al contador");
		const late = await pushes(() => new Reminders(acp).deliverDue());
		expect(late).toHaveLength(1);
		expect(late[0].title).toBe("Manager · Recordatorio atrasado");
		expect(late[0].body).toMatch(
			/^Llamar al contador · era para el (lun|mar|mié|jue|vie|sáb|dom) \d\d-\d\d, \d\d:\d\d$/,
		);
		db.prepare("DELETE FROM external_waits").run();
		await setProfile({ proactive: false });
		for (const t of ["Primero", "Segundo", "Tercero"]) {
			await setProfile({ proactive: true });
			await dueAgo(3_600_000, t);
			await setProfile({ proactive: false });
		}
		await setProfile({ proactive: true });
		const many = await pushes(() => new Reminders(acp).deliverDue());
		expect(many).toEqual([
			expect.objectContaining({ title: "Manager · 3 recordatorios", body: "Primero · y 2 más" }),
		]);
	});

	it("two rounds at once notify once (the claim in the base)", async () => {
		await dueAgo(60_000, "Una sola vez");
		const sent = await pushes(() =>
			Promise.all([new Reminders(acp).deliverDue(), new Reminders(acp).deliverDue()]),
		);
		expect(sent).toHaveLength(1);
	});

	it("privacy: a secret added after the declaration is redacted in the push; the body is the text, nothing else", async () => {
		await dueAgo(60_000, "Rotar zz-clave-nueva-9876");
		expect(
			(
				await call("POST", `/projects/${PA}/secrets`, {
					body: { name: "NUEVA", value: "zz-clave-nueva-9876" },
				})
			).status,
		).toBeLessThan(300);
		const [p] = await pushes(() => new Reminders(acp).deliverDue());
		expect(p.body).not.toContain("zz-clave-nueva-9876");
		expect(p.body.startsWith("Rotar ")).toBe(true);
		await call("DELETE", `/projects/${PA}/secrets/NUEVA`);
	});

	it("a snooze is a new delivery: notified again", async () => {
		const id = await dueAgo(60_000, "Otra vez");
		expect(await pushes(() => new Reminders(acp).deliverDue())).toHaveLength(1);
		expect(
			(await call("POST", `/manager/reminders/${id}/snooze`, { body: { at: localAt(1, "12:00") } }))
				.status,
		).toBe(200);
		expect(reminders()[0].notified_at).toBeNull();
	});
});

describe("the person's routes", () => {
	async function declared() {
		const m = run();
		const r = await declare({ at: localAt(2, "09:00"), text: "Pagar la luz" });
		end(m);
		return Number(r.json.id);
	}

	it("list, cancel, undo by snooze, snooze, Listo and its undo — never a turn", async () => {
		const id = await declared();
		const list = await call("GET", "/manager/reminders");
		expect(list.status).toBe(200);
		expect(list.json).toEqual([
			expect.objectContaining({ id, text: "Pagar la luz", state: "open" }),
		]);
		const at = String((list.json as unknown as Array<{ at: string }>)[0].at);
		expect((await call("POST", `/manager/reminders/${id}/cancel`)).json).toMatchObject({
			state: "cancelled",
			reason: "cancelled-by-owner",
		});
		expect(await call("POST", `/manager/reminders/${id}/cancel`)).toMatchObject({
			status: 409,
			error: "reminder-not-open",
		});
		// «Deshacer»: back at its hour.
		expect(
			(
				await call("POST", `/manager/reminders/${id}/snooze`, {
					body: { at: `${at.slice(0, 16)}Z` },
				})
			).json,
		).toMatchObject({ state: "open", at });
		const later = localAt(3, "10:30");
		const s = await call("POST", `/manager/reminders/${id}/snooze`, { body: { at: later } });
		expect(s.json).toMatchObject({ state: "open" });
		expect(s.json.local).toMatch(/ 10:30$/);
		expect(await call("POST", `/manager/reminders/${id}/done`)).toMatchObject({
			status: 409,
			error: "reminder-not-delivered",
		});
		// Delivered, then «Listo» and its undo; then «Posponer» opens it again.
		db.prepare(
			"UPDATE external_waits SET state = 'met', delivery = 'delivered', closed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
		).run(id);
		expect((await call("POST", `/manager/reminders/${id}/done`)).json).toMatchObject({
			done: true,
		});
		expect(
			(await call("POST", `/manager/reminders/${id}/done`, { body: { done: false } })).json,
		).toMatchObject({
			done: false,
		});
		expect(
			(await call("POST", `/manager/reminders/${id}/snooze`, { body: { at: localAt(4, "09:00") } }))
				.json,
		).toMatchObject({ state: "open", deliveredMessageId: null });
		for (const [body, error] of [
			[{ at: "2020-01-01T09:00" }, "at-past"],
			[{ at: "x" }, "bad-at"],
		] as const)
			expect(await call("POST", `/manager/reminders/${id}/snooze`, { body })).toMatchObject({
				status: 400,
				error,
			});
		expect(
			db
				.prepare("SELECT COUNT(*) AS n FROM agent_messages WHERE state IN ('pending', 'running')")
				.get(),
		).toEqual({ n: 0 });
	});

	it("the person's only: any agent credential gets 403, another person 404", async () => {
		const id = await declared();
		const m = run();
		for (const token of [managerToken(), acp.tokenFor(devId, "c:")])
			for (const [method, path] of [
				["GET", "/manager/reminders"],
				["POST", `/manager/reminders/${id}/done`],
				["POST", `/manager/reminders/${id}/snooze`],
				["POST", `/manager/reminders/${id}/cancel`],
			])
				expect(
					await call(method, path, { agent: token, body: method === "GET" ? undefined : {} }),
					path,
				).toMatchObject({
					status: 403,
					error: "owner-only",
				});
		end(m);
		expect(await call("POST", `/manager/reminders/${id}/cancel`, { user: OTHER })).toMatchObject({
			status: 404,
			error: "reminder-not-found",
		});
		expect((await call("GET", "/manager/reminders", { user: OTHER })).json).toEqual([]);
		expect(reminders()[0]).toMatchObject({ state: "open" });
	});
});
