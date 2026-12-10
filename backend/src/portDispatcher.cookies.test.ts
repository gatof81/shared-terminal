/**
 * portDispatcher.cookies.test.ts — the app's auth cookie never reaches a
 * proxied port.
 *
 * Drives the REAL dispatcher (real http-proxy) against a real upstream on
 * 127.0.0.1 that records the `Cookie` header it receives, over HTTP and over
 * a WebSocket upgrade, on a private and a public port.
 */

import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import { createPortDispatcher, stripAuthCookie } from "./portDispatcher.js";

const SID = "0f8b2c1e-3a4d-4e5f-8a9b-0c1d2e3f4a5b";
const BASE = "tunnel.example.com";

let upstream: http.Server;
let upstreamWss: WebSocketServer;
let upstreamPort = 0;
let server: http.Server;
let serverPort = 0;
let isPublic = false;
// What the upstream saw: `null` = the request carried no Cookie header.
let seen: Array<string | null> = [];

beforeAll(async () => {
	upstream = http.createServer((req, res) => {
		seen.push(req.headers.cookie ?? null);
		res.end("ok");
	});
	upstreamWss = new WebSocketServer({ server: upstream });
	upstreamWss.on("connection", (ws, req) => {
		seen.push(req.headers.cookie ?? null);
		ws.send("hi");
	});
	await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
	upstreamPort = (upstream.address() as AddressInfo).port;

	const dispatcher = createPortDispatcher({
		baseDomain: BASE,
		corsOrigins: [],
		lookupTarget: vi.fn(async () => ({ containerName: "127.0.0.1", isPublic, ownerUserId: "u1" })),
		verifyToken: vi.fn((t) => (t === "good" ? { sub: "u1", username: "owner" } : null)),
	});
	server = http.createServer((req, res) => dispatcher.middleware(req, res, () => res.end("next")));
	server.on("upgrade", (req, socket, head) => {
		if (!dispatcher.handleUpgrade(req, socket, head)) socket.destroy();
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	serverPort = (server.address() as AddressInfo).port;
});

afterAll(async () => {
	upstreamWss.close();
	await new Promise<void>((r) => server.close(() => r()));
	await new Promise<void>((r) => upstream.close(() => r()));
});

beforeEach(() => {
	seen = [];
});

function host(): string {
	return `p${upstreamPort}-${SID}.${BASE}`;
}

function httpGet(cookie: string): Promise<number> {
	return new Promise((resolve, reject) => {
		const req = http.request(
			{ host: "127.0.0.1", port: serverPort, path: "/", headers: { host: host(), cookie } },
			(res) => {
				res.resume();
				res.on("end", () => resolve(res.statusCode ?? 0));
			},
		);
		req.on("error", reject);
		req.end();
	});
}

function wsOpen(cookie: string): Promise<string> {
	return new Promise((resolve, reject) => {
		const ws = new WebSocket(`ws://127.0.0.1:${serverPort}/`, {
			headers: { host: host(), cookie },
		});
		ws.on("message", (data) => {
			ws.close();
			resolve(data.toString());
		});
		ws.on("error", reject);
	});
}

describe.each([
	["private", false],
	["public", true],
])("%s port", (_label, pub) => {
	beforeEach(() => {
		isPublic = pub;
	});

	it("HTTP: the upstream gets the other cookies, never st_token", async () => {
		expect(await httpGet("a=1; st_token=good; b=2")).toBe(200);
		expect(seen).toEqual(["a=1; b=2"]);
	});

	it("HTTP: with st_token the only cookie, the Cookie header disappears", async () => {
		expect(await httpGet("st_token=good")).toBe(200);
		expect(seen).toEqual([null]);
	});

	it("WS: the upstream gets the other cookies, never st_token", async () => {
		expect(await wsOpen("st_token=good; theme=dark")).toBe("hi");
		expect(seen).toEqual(["theme=dark"]);
	});

	it("WS: with st_token the only cookie, the Cookie header disappears", async () => {
		expect(await wsOpen("st_token=good")).toBe("hi");
		expect(seen).toEqual([null]);
	});
});

describe("stripAuthCookie", () => {
	it("drops every st_token pair and keeps the rest in order", () => {
		expect(stripAuthCookie("st_token=x; a=1;st_token=y ;b=2")).toBe("a=1; b=2");
	});

	it("keeps cookies whose name only contains st_token", () => {
		expect(stripAuthCookie("my_st_token=1; st_token2=2")).toBe("my_st_token=1; st_token2=2");
	});

	it("undefined when nothing is left or nothing was sent", () => {
		expect(stripAuthCookie("st_token=x")).toBeUndefined();
		expect(stripAuthCookie(" ; st_token=x; ")).toBeUndefined();
		expect(stripAuthCookie(undefined)).toBeUndefined();
		expect(stripAuthCookie("")).toBeUndefined();
	});
});
