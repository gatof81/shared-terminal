/**
 * 8D·3 (#1409): the digest — armed from the profile, checked before any model
 * (rule 6), held without queueing (§4, §12.3) or by the caps (rule 7), run in
 * «Resúmenes» as its own root, and «Correrlo ahora».
 */
import type http from "node:http";
import type { AddressInfo } from "node:net";
import type { DatabaseSync as DatabaseSyncT } from "node:sqlite";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openTestDb, type TestDb } from "../sqliteDb.testutil.js";
import { DIGEST_ACTIVATIONS_MAX, digestTopicKey, tokensOf } from "./digest.js";
import { quietAwayWindow } from "./quietAway.testutil.js";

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
const MANAGER_ID = "e8d30000-0000-4000-8000-00000000a001";
const SID = "e8d30000-0000-4000-8000-000000000001";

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
const topicId = () =>
	(
		db
			.prepare("SELECT id FROM conversations WHERE client_request_id = ?")
			.get(digestTopicKey(OWNER)) as { id: string } | undefined
	)?.id;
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
 * every case runs at whatever hour the suite does, never inside 22–08 by chance,
 * and the window itself never covers the clock or the 08:00 digest (#1435).
 */
const quietAway = () =>
	db
		.prepare("UPDATE manager_profile SET quiet_from = ?, quiet_to = ? WHERE owner_user_id = ?")
		.run(...quietAwayWindow(TZ), OWNER);
/** «Resúmenes» as the person's list shows it (pinned, unread). */
const topicView = async () =>
	(
		(await call("GET", `/projects/${SPACE}/conversations`)).json as unknown as Array<{
			id: string;
			pinnedAt?: string | null;
			unread?: number;
		}>
	).find((c) => c.id === topicId()) ?? {};

beforeAll(async () => {
	vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
	testDb = await openTestDb();
	db = testDb.db;
	db.prepare("INSERT INTO users (id, username, password_hash) VALUES (?, 'owner', 'x')").run(OWNER);
	db.prepare(
		"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, 'manager', 'st-e8d3manager', 'running')",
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
	const { acpRouterDeps } = await import("../routes/acpRouter.testutil.js");
	acp = new AcpAgents(acpConfigFromEnv("/nonexistent", 3001), {} as never);
	const app = express();
	app.use("/api/acp", buildAcpRouter(acpRouterDeps(acp, {} as never)));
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

describe("pure", () => {
	it("«Resúmenes»'s key is a UUID v4 of the person; a turn's tokens are each prompt's total", () => {
		expect(digestTopicKey(OWNER)).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/,
		);
		expect(digestTopicKey(OWNER)).toBe(digestTopicKey(OWNER));
		expect(digestTopicKey("otro")).not.toBe(digestTopicKey(OWNER));
		expect(
			tokensOf(
				JSON.stringify([
					{ usage: { totalTokens: 10 } },
					{ usage: { inputTokens: 3, outputTokens: 2 } },
				]),
			),
		).toBe(15);
		expect(tokensOf(null)).toBe(0);
		expect(tokensOf("no")).toBe(0);
	});
});

describe("armed from the profile", () => {
	it("the save arms it at once; off cancels it; the round re-arms one closed", async () => {
		expect(openDigest()).toMatchObject({ agent: "manager", project_id: SPACE, root_id: null });
		await call("PUT", "/manager/profile", { digestOn: false });
		expect(openDigest()).toBeUndefined();
		await call("PUT", "/manager/profile", { digestOn: true });
		expect(openDigest()).toBeDefined();
	});
});

describe("the check before any model (rule 6)", () => {
	it("no news: no session opened, a dim line in «Resúmenes» (pinned, not bold), nothing counted, the next one armed", async () => {
		markersNow();
		const id = dueNow();
		await round();
		const [line] = toManager();
		expect(line).toMatchObject({
			from_id: "system",
			state: "done",
			attempts: 0,
			result_text: null,
			conversation_id: topicId(),
		});
		expect(String(line.body)).toMatch(/^08:00 · Resumen · sin novedades/);
		expect(JSON.parse(String(line.wait_json))).toMatchObject({ kind: "digest", outcome: "quiet" });
		expect(
			db.prepare("SELECT state, delivery, delivery_note FROM external_waits WHERE id = ?").get(id),
		).toEqual({
			state: "met",
			delivery: "suppressed",
			delivery_note: "quiet",
		});
		const topic = (await topicView()) as {
			pinnedAt?: unknown;
			unread?: number;
		};
		expect(topic.pinnedAt).toBeTruthy();
		expect(topic.unread ?? 0).toBe(0);
		expect(Number(openDigest()?.id)).not.toBe(id);
		expect((await call("GET", "/manager/digest")).json).toMatchObject({
			today: { activations: 0, activationsMax: DIGEST_ACTIVATIONS_MAX, tokensCapReached: false },
		});
	});

	it("with news: a request of Shared Terminal in «Resúmenes», its own root, naming only the projects with news", async () => {
		markersNow();
		await call("POST", "/tasks", { projectId: PA, title: "Integración de pagos" });
		const id = dueNow();
		await round();
		const [m] = toManager();
		expect(m).toMatchObject({
			from_id: "system",
			kind: "request",
			state: "pending",
			root_id: null,
			wait_id: null,
			conversation_id: topicId(),
			project_id: SPACE,
		});
		expect(JSON.parse(String(m.wait_json))).toMatchObject({
			kind: "digest",
			trigger: "scheduled",
			waitId: id,
			projects: ["Proyecto A"],
		});
		const body = String(m.body);
		expect(body).toContain("Novedades desde tu última lectura en: «Proyecto A».");
		expect(body).toContain("Sin novedades: «Proyecto B».");
		expect(body).toContain("Qué cubrir, en palabras de la persona: «Lo que me espera».");
		expect(
			db.prepare("SELECT delivery, delivered_message_id FROM external_waits WHERE id = ?").get(id),
		).toEqual({
			delivery: "delivered",
			delivered_message_id: m.id,
		});
		expect((await call("GET", "/manager/digest")).json).toMatchObject({
			today: { activations: 1 },
		});
		// A round cut after its message (the wait left open): settled, never a second one.
		db.prepare(
			"UPDATE external_waits SET state = 'cancelled' WHERE kind = 'digest' AND id <> ? AND state = 'open'",
		).run(id);
		db.prepare("UPDATE external_waits SET state = 'open', delivery = NULL WHERE id = ?").run(id);
		await round();
		expect(toManager()).toHaveLength(1);
		expect(db.prepare("SELECT delivery FROM external_waits WHERE id = ?").get(id)).toEqual({
			delivery: "delivered",
		});
	});

	it("«sin movimiento» counts once per crossing, every day", async () => {
		const h = (n: number) => new Date(Date.now() - n * 3_600_000).toISOString();
		db.prepare(
			"INSERT INTO tasks (owner_user_id, project_id, title, status, created_by, updated_by, updated_at, created_at) VALUES (?, ?, 'Pagos', 'doing', 'owner', 'owner', ?, ?)",
		).run(OWNER, PB, h(30), h(30));
		markersNow();
		const { ManagerChanges } = await import("./changes.js");
		const c = new ManagerChanges(acp);
		const b = (prev: string | null) =>
			c.news(OWNER, prev).then((n) => n.find((x) => x.projectId === PB));
		// Crossed 24 h since the previous digest (10 h ago): news.
		const crossed = await b(h(10));
		expect(crossed, JSON.stringify(crossed)).toMatchObject({ lines: 0, still: true });
		// Already past it at the previous digest (2 h ago it was 28 h still): not again.
		expect(await b(h(2))).toMatchObject({ still: false });
		db.prepare("DELETE FROM tasks").run();
	});
});

describe("held, never queued (§4, §12.3) and the caps (rule 7)", () => {
	async function heldBy(prep: () => void, reason: string) {
		db.prepare("DELETE FROM agent_messages").run();
		db.prepare("DELETE FROM external_waits").run();
		await call("PUT", "/manager/profile", { digestOn: false });
		await call("PUT", "/manager/profile", { digestOn: true });
		await call("POST", "/tasks", { projectId: PA, title: `Algo nuevo ${reason}` });
		prep();
		const id = dueNow();
		await round();
		const block = toManager().find((m) => /"outcome":"held"/.test(String(m.wait_json)));
		expect(block, reason).toMatchObject({ state: "done", attempts: 0, conversation_id: topicId() });
		expect(JSON.parse(String(block?.wait_json))).toMatchObject({
			outcome: "held",
			reason,
			coveredBy: null,
		});
		expect(
			toManager().filter(
				(m) => m.state === "pending" && /"trigger":"scheduled"/.test(String(m.wait_json)),
			),
		).toEqual([]);
		expect(db.prepare("SELECT delivery_note FROM external_waits WHERE id = ?").get(id)).toEqual({
			delivery_note: reason,
		});
		return block as Record<string, unknown>;
	}

	it("session stopped, login needed, previous digest in course, activations and tokens of today: a «No corrió» block, bold, with its code", async () => {
		await heldBy(
			() => db.prepare("UPDATE sessions SET status = 'stopped'").run(),
			"session-stopped",
		);
		const topic = (await topicView()) as { unread?: number };
		expect(topic.unread).toBeGreaterThan(0);
		db.prepare("UPDATE sessions SET status = 'running'").run();
		// The adapter's last word on its login was «required».
		const auth = vi.spyOn(acp, "authRequired").mockReturnValue(true);
		try {
			await heldBy(() => undefined, "login-needed");
		} finally {
			auth.mockRestore();
		}
		await heldBy(
			() =>
				db
					.prepare(
						"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, profile_attempt, project_id, wait_json) VALUES (?, 'system', 'manager', 'request', 'x', 'running', 1, 1, ?, '{\"kind\":\"digest\",\"trigger\":\"manual\"}')",
					)
					.run(OWNER, SPACE),
			"previous-running",
		);
		await heldBy(() => {
			for (let i = 0; i < DIGEST_ACTIVATIONS_MAX; i++)
				db.prepare(
					"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id, wait_json) VALUES (?, 'system', 'manager', 'request', 'x', 'done', ?, '{\"kind\":\"digest\",\"trigger\":\"scheduled\"}')",
				).run(OWNER, SPACE);
		}, "activation-cap");
		await heldBy(
			() =>
				db
					.prepare(
						"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, project_id, usage_json) VALUES (?, 'system', 'manager', 'request', 'x', 'done', 1, ?, ?)",
					)
					.run(OWNER, SPACE, JSON.stringify([{ usage: { totalTokens: 2_000_000 } }])),
			"token-cap",
		);
	});

	it("«Correrlo ahora»: the person's request, no cap; marks its block; a later digest covers the blocks", async () => {
		const block = await heldBy(
			() => db.prepare("UPDATE sessions SET status = 'stopped'").run(),
			"session-stopped",
		);
		const run = await call("POST", "/manager/digest/run", {
			clientId: "c0ffee00-run-1",
			messageId: block.id,
		});
		expect(run.status).toBe(201);
		const m = db
			.prepare("SELECT * FROM agent_messages WHERE id = ?")
			.get(run.json.messageId) as Record<string, unknown>;
		expect(m).toMatchObject({
			from_id: "system",
			state: "pending",
			conversation_id: topicId(),
			root_id: null,
		});
		expect(JSON.parse(String(m.wait_json))).toMatchObject({
			kind: "digest",
			trigger: "manual",
			block: block.id,
		});
		const after = JSON.parse(
			String(
				(
					db.prepare("SELECT wait_json FROM agent_messages WHERE id = ?").get(block.id) as {
						wait_json: string;
					}
				).wait_json,
			),
		);
		expect(after).toMatchObject({ ranBy: m.id, coveredBy: m.id });
		// The same press again: the same run.
		expect(
			await call("POST", "/manager/digest/run", {
				clientId: "c0ffee00-run-1",
				messageId: block.id,
			}),
		).toMatchObject({
			status: 200,
			json: { messageId: m.id, replayed: true },
		});
		expect((await call("GET", "/manager/digest")).json).toMatchObject({
			today: { activations: 0 },
		});
		for (const [body, status, error] of [
			[{ clientId: "c0ffee00-run-2", messageId: 999999 }, 404, "digest-block-not-found"],
			[{ clientId: "x" }, 400, "bad-client-id"],
		] as const)
			expect(await call("POST", "/manager/digest/run", body)).toMatchObject({ status, error });
		// An agent's credential: the person's only.
		expect(
			await call(
				"POST",
				"/manager/digest/run",
				{ clientId: "c0ffee00-run-3" },
				acp.tokenFor(MANAGER_ID, "c:"),
			),
		).toMatchObject({
			status: 403,
			error: "owner-only",
		});
	});

	it("a late one inside the quiet window waits, open, for the first round after it (rule 9)", async () => {
		await call("POST", "/tasks", { projectId: PA, title: "Algo de noche" });
		const id = dueNow();
		// A window around the clock now: what a late digest meets at night.
		db.prepare(
			"UPDATE manager_profile SET quiet_from = ?, quiet_to = ? WHERE owner_user_id = ?",
		).run(hhmmIn(-3_600_000), hhmmIn(3_600_000), OWNER);
		await round();
		expect(toManager()).toEqual([]);
		expect(db.prepare("SELECT state FROM external_waits WHERE id = ?").get(id)).toEqual({
			state: "open",
		});
		quietAway();
		await round();
		expect(db.prepare("SELECT delivery FROM external_waits WHERE id = ?").get(id)).toEqual({
			delivery: "delivered",
		});
	});

	it("the switch off or the server-wide stop: it does not run, no line; the next one is armed", async () => {
		await call("PUT", "/manager/profile", { proactive: false });
		await call("POST", "/tasks", { projectId: PA, title: "Algo" });
		let id = dueNow();
		await round();
		expect(toManager()).toEqual([]);
		expect(db.prepare("SELECT delivery_note FROM external_waits WHERE id = ?").get(id)).toEqual({
			delivery_note: "proactive-off",
		});
		expect(openDigest()).toBeDefined();
		await call("PUT", "/manager/profile", { proactive: true });
		db.prepare("INSERT INTO automation_stop (id, stopped_by) VALUES (1, ?)").run(OWNER);
		id = dueNow();
		await round();
		expect(toManager()).toEqual([]);
		expect(db.prepare("SELECT delivery FROM external_waits WHERE id = ?").get(id)).toEqual({
			delivery: "stopped",
		});
	});
});

describe("the push (8D·4: rule 8, adenda §3)", () => {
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
	/** The digest's turn ends with the model's report (anything it wrote). */
	const finish = (id: number, report: string) => {
		const row = db
			.prepare(
				"UPDATE agent_messages SET state = 'done', result_text = ?, finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? RETURNING *",
			)
			.get(report, id) as import("./agents.js").MessageRow;
		acp.emit(OWNER, { type: "message", message: row });
	};

	it("when its turn is done: «‹Nombre› · Resumen» with the backend's counts only — no report, no project — once", async () => {
		await call("PUT", "/manager/profile", { displayName: "Ada" });
		markersNow();
		await call("POST", "/tasks", { projectId: PA, title: "SECRETO-de-proyecto uno" });
		await call("POST", "/tasks", { projectId: PA, title: "dos" });
		await call("POST", "/tasks", { projectId: PB, title: "tres" });
		const sentAtDelivery = await pushes(async () => {
			dueNow();
			await round();
		});
		// Delivered, not yet answered: nothing (the report is not there).
		expect(sentAtDelivery).toEqual([]);
		const [m] = toManager();
		const sent = await pushes(async () => {
			finish(Number(m.id), "Informe del modelo: hacé X ya. SECRETO-de-proyecto");
			finish(Number(m.id), "otra vez");
		});
		expect(sent).toEqual([
			{
				title: "Ada · Resumen",
				body: "3 novedades en 2 proyectos",
				kind: "digest",
				url: `#/projects/${SPACE}/c/${topicId()}`,
				tag: expect.stringMatching(/^acp-digest-\d+$/),
			},
		]);
		// A restart (a new process) and the same frame: still once.
		expect(await pushes(async () => finish(Number(m.id), "x"))).toEqual([]);
		// A digest without the backend's counts (sent before this push existed): no notice.
		db.prepare("UPDATE external_waits SET notified_at = NULL WHERE id = ?").run(
			JSON.parse(String(m.wait_json)).waitId,
		);
		db.prepare(
			"UPDATE agent_messages SET wait_json = json_remove(wait_json, '$.counts') WHERE id = ?",
		).run(m.id);
		expect(await pushes(async () => finish(Number(m.id), "x"))).toEqual([]);
	});

	it("singular, and what waits: «1 novedad en 1 proyecto · 1 te espera»; «te esperan» from 2", async () => {
		const { digestBody } = await import("./push.js");
		expect(digestBody({ news: 1, projects: 1, waiting: 1 })).toBe(
			"1 novedad en 1 proyecto · 1 te espera",
		);
		expect(digestBody({ news: 4, projects: 2, waiting: 2 })).toBe(
			"4 novedades en 2 proyectos · 2 te esperan",
		);
		expect(digestBody({ news: 2, projects: 1, waiting: 0 })).toBe("2 novedades en 1 proyecto");
	});

	it("no push for the quiet line, a «No corrió» block or «Correrlo ahora»", async () => {
		markersNow();
		const quiet = await pushes(async () => {
			dueNow();
			await round();
		});
		expect(quiet).toEqual([]);
		await call("POST", "/tasks", { projectId: PA, title: "algo" });
		db.prepare("UPDATE sessions SET status = 'stopped'").run();
		const held = await pushes(async () => {
			dueNow();
			await round();
		});
		expect(held).toEqual([]);
		db.prepare("UPDATE sessions SET status = 'running'").run();
		const run = await call("POST", "/manager/digest/run", { clientId: "c0ffee00-push-1" });
		const manual = await pushes(async () => finish(Number(run.json.messageId), "informe"));
		expect(manual).toEqual([]);
	});
});
