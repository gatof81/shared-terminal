/**
 * csrfOrigin.test.ts — `requireAllowedOrigin`, the CSRF guard index.ts mounts
 * before every route.
 *
 * Real HTTP over a real socket: a cross-site HTML form POST (urlencoded, no
 * preflight — exactly what a foreign page can make a logged-in browser send
 * with the cookie) against write routes of every router, answered 403 before
 * the route runs; the same request from the frontend's origin and from a
 * non-browser caller (no Origin) reaches the route.
 */

import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterEach, describe, expect, it } from "vitest";
import { isAllowedWriteOrigin, requireAllowedOrigin } from "./auth.js";

const PAGES = "https://shared-terminal.pages.dev";
const WRITES: Array<[string, string]> = [
	["POST", "/api/acp/conversations/read"],
	["POST", "/api/admin/automation/stop"],
	["POST", "/api/sessions"],
	["POST", "/api/auth/logout"],
	["DELETE", "/api/sessions/abc"],
	["PATCH", "/api/sessions/abc"],
	["PUT", "/api/templates/abc"],
];

let server: http.Server | null = null;
let reached: string[] = [];

afterEach(async () => {
	if (server) await new Promise<void>((r) => server?.close(() => r()));
	server = null;
	reached = [];
});

async function start(origins: string[], nodeEnv = "production"): Promise<string> {
	const app = express();
	app.use(requireAllowedOrigin(origins, nodeEnv));
	app.use((req, res) => {
		reached.push(`${req.method} ${req.path}`);
		res.json({ ok: true });
	});
	server = http.createServer(app);
	await new Promise<void>((r) => server?.listen(0, "127.0.0.1", r));
	return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function send(base: string, method: string, path: string, origin?: string): Promise<Response> {
	return fetch(base + path, {
		method,
		headers: {
			"content-type": "application/x-www-form-urlencoded",
			cookie: "st_token=victim",
			...(origin !== undefined ? { origin } : {}),
		},
		body: "x=1",
	});
}

describe("requireAllowedOrigin", () => {
	it.each(
		WRITES,
	)("a cross-site form %s %s is 403 bad-origin and never reaches the route", async (m, p) => {
		const base = await start([PAGES]);
		const res = await send(base, m, p, "https://evil.example");
		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({ error: "bad-origin", code: "bad-origin" });
		expect(reached).toEqual([]);
	});

	it.each(WRITES)("the same %s %s from the frontend's origin passes", async (m, p) => {
		const base = await start([PAGES]);
		expect((await send(base, m, p, PAGES)).status).toBe(200);
		expect(reached).toEqual([`${m} ${p}`]);
	});

	it.each(WRITES)("the same %s %s with no Origin (st, runner, curl) passes", async (m, p) => {
		const base = await start([PAGES]);
		expect((await send(base, m, p)).status).toBe(200);
	});

	it("Origin: null is refused, even with CORS_ORIGINS=* outside production", async () => {
		const base = await start(["*"], "development");
		expect((await send(base, "POST", "/api/auth/logout", "null")).status).toBe(403);
		expect(reached).toEqual([]);
	});

	it("CORS_ORIGINS=* outside production does not block (dev/lab)", async () => {
		const base = await start(["*"], "development");
		expect((await send(base, "POST", "/api/sessions", "http://localhost:5173")).status).toBe(200);
	});

	it("a single-label glob entry admits a Pages preview, not a deeper host", async () => {
		const base = await start(["https://*.shared-terminal.pages.dev"]);
		expect(
			(await send(base, "POST", "/api/sessions", "https://abc123.shared-terminal.pages.dev"))
				.status,
		).toBe(200);
		expect(
			(await send(base, "POST", "/api/sessions", "https://a.b.shared-terminal.pages.dev")).status,
		).toBe(403);
	});

	it("safe methods are never gated", async () => {
		const base = await start([PAGES]);
		for (const method of ["GET", "HEAD", "OPTIONS"]) {
			const res = await fetch(`${base}/api/auth/status`, {
				method,
				headers: { origin: "https://evil.example" },
			});
			expect(res.status).toBe(200);
		}
	});
});

describe("isAllowedWriteOrigin", () => {
	it("empty Origin is a non-browser caller", () => {
		expect(isAllowedWriteOrigin("", [PAGES], "production")).toBe(true);
		expect(isAllowedWriteOrigin(undefined, [PAGES], "production")).toBe(true);
	});

	it("CORS_ORIGINS=* in production admits no browser origin", () => {
		expect(isAllowedWriteOrigin(PAGES, ["*"], "production")).toBe(false);
	});
});
