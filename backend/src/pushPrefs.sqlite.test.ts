/**
 * Push preferences per subscription (#893): each device turns notice kinds
 * off, and the backend never sends those there. Real database, real routes;
 * only the push service (web-push) is stubbed.
 */

import type http from "node:http";
import type { AddressInfo } from "node:net";
import express, { type NextFunction, type Request, type Response } from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openTestDb, type TestDb } from "./sqliteDb.testutil.js";

const webpushStubs = vi.hoisted(() => ({
	setVapidDetails: vi.fn(),
	sendNotification: vi.fn(async (_sub: { endpoint: string }, _body: string) => undefined),
}));
vi.mock("web-push", () => ({ default: webpushStubs }));

const PHONE = "https://fcm.googleapis.com/fcm/send/phone";
const LAPTOP = "https://fcm.googleapis.com/fcm/send/laptop";
const BARE = "https://fcm.googleapis.com/fcm/send/bare";
const OTHERS = "https://fcm.googleapis.com/fcm/send/others";

let testDb: TestDb;
let server: http.Server;
let base = "";
let sendToUser: typeof import("./webPush.js").sendToUser;
let upsert: typeof import("./pushSubscriptions.js").upsertSubscription;

beforeAll(async () => {
	process.env.VAPID_PUBLIC_KEY = "pub";
	process.env.VAPID_PRIVATE_KEY = "priv";
	process.env.VAPID_SUBJECT = "mailto:test@example.invalid";
	testDb = await openTestDb();
	for (const u of ["u1", "u2"])
		testDb.db
			.prepare("INSERT INTO users (id, username, password_hash) VALUES (?, ?, 'x')")
			.run(u, u);
	const webPush = await import("./webPush.js");
	webPush.configureWebPush();
	sendToUser = webPush.sendToUser;
	upsert = (await import("./pushSubscriptions.js")).upsertSubscription;
	const { registerPushRoutes } = await import("./routes/push.js");
	const app = express();
	app.use(express.json());
	app.use((req: Request, _res: Response, next: NextFunction) => {
		(req as Request & { userId?: string }).userId = String(req.headers["x-test-user"] ?? "u1");
		next();
	});
	const router = express.Router();
	registerPushRoutes(router, {} as never);
	app.use("/api", router);
	server = app.listen(0);
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
	for (const endpoint of [PHONE, LAPTOP, BARE])
		await upsert("u1", { endpoint, p256dh: "k", auth: "a" });
	await upsert("u2", { endpoint: OTHERS, p256dh: "k", auth: "a" });
});
afterAll(async () => {
	server.close();
	await testDb.close();
});
beforeEach(() => webpushStubs.sendNotification.mockClear());

const call = async (method: string, body: unknown, user = "u1") => {
	const r = await fetch(`${base}/push/preferences`, {
		method,
		headers: { "content-type": "application/json", "x-test-user": user },
		body: JSON.stringify(body),
	});
	return { status: r.status, body: await r.json() };
};
const sentTo = () => webpushStubs.sendNotification.mock.calls.map((c) => c[0].endpoint).sort();

describe("push preferences per subscription (#893)", () => {
	it("v37; a subscription with no preferences has each kind at its default: every one on but the digest (8D)", async () => {
		expect(
			testDb.db.prepare("SELECT 1 FROM schema_migrations WHERE version = 37").get(),
		).toBeTruthy();
		expect((await call("POST", { endpoint: BARE })).body).toEqual({
			question: true,
			uncertain: true,
			goal: true,
			session: true,
			wait: true,
			reminder: true,
			digest: false,
		});
	});

	it("a partial change keeps the other kinds; only the caller's own subscription; bad input is 400", async () => {
		const r = await call("PATCH", { endpoint: PHONE, goal: false });
		expect(r.status).toBe(200);
		expect(r.body).toEqual({
			question: true,
			uncertain: true,
			goal: false,
			session: true,
			wait: true,
			reminder: true,
			digest: false,
		});
		// The digest is turned on per device, like any kind.
		expect((await call("PATCH", { endpoint: PHONE, digest: true })).body).toMatchObject({
			digest: true,
			reminder: true,
		});
		await call("PATCH", { endpoint: PHONE, digest: false });
		expect((await call("PATCH", { endpoint: PHONE, session: false })).body).toMatchObject({
			goal: false,
			session: false,
		});
		await call("PATCH", { endpoint: PHONE, session: true });
		expect((await call("POST", { endpoint: OTHERS })).status).toBe(404);
		expect((await call("PATCH", { endpoint: OTHERS, goal: false })).status).toBe(404);
		expect((await call("PATCH", { endpoint: PHONE, goal: "no" })).status).toBe(400);
		expect((await call("PATCH", { endpoint: PHONE, other: false })).status).toBe(400);
		expect((await call("POST", {})).status).toBe(400);
	});

	it("8D: the digest reaches only a device that turned it on; the reminder every device by default", async () => {
		await call("PATCH", { endpoint: LAPTOP, digest: true });
		await sendToUser("u1", { title: "Ada · Resumen", body: "x", kind: "digest" });
		expect(sentTo()).toEqual([LAPTOP]);
		webpushStubs.sendNotification.mockClear();
		await sendToUser("u1", { title: "Ada · Recordatorio", body: "x", kind: "reminder" });
		expect(sentTo()).toEqual([BARE, LAPTOP, PHONE].sort());
		webpushStubs.sendNotification.mockClear();
		await call("PATCH", { endpoint: LAPTOP, digest: false });
	});

	it("the phone with `goal` off gets the question, not the goal; the other devices get both", async () => {
		await sendToUser("u1", { title: "Objetivo terminado", body: "x", kind: "goal" });
		expect(sentTo()).toEqual([BARE, LAPTOP].sort());
		webpushStubs.sendNotification.mockClear();
		await sendToUser("u1", { title: "@qa te pregunta", body: "x", kind: "question" });
		expect(sentTo()).toEqual([BARE, LAPTOP, PHONE].sort());
		webpushStubs.sendNotification.mockClear();
		// An unknown kind, or none, is sent everywhere.
		await sendToUser("u1", { title: "t", body: "x", kind: "nuevo" });
		await sendToUser("u1", { title: "t", body: "x" });
		expect(sentTo()).toEqual([BARE, BARE, LAPTOP, LAPTOP, PHONE, PHONE].sort());
	});

	it("re-subscribing keeps the choices; a device that changes accounts starts with all on", async () => {
		await upsert("u1", { endpoint: PHONE, p256dh: "k2", auth: "a2" });
		expect((await call("POST", { endpoint: PHONE })).body.goal).toBe(false);
		await upsert("u2", { endpoint: PHONE, p256dh: "k3", auth: "a3" });
		expect((await call("POST", { endpoint: PHONE }, "u2")).body.goal).toBe(true);
	});
});
