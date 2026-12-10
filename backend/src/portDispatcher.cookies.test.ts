/**
 * portDispatcher.cookies.test.ts — the app's auth cookie never reaches a
 * proxied port, and a proxied port can never set it.
 *
 * Drives the REAL dispatcher (real http-proxy) against a real upstream on
 * 127.0.0.1 that records the `Cookie` header it receives and answers with
 * `Set-Cookie`s of its own, over HTTP and over a WebSocket handshake
 * (accepted and refused), on a private and a public port.
 */

import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import { createPortDispatcher, stripAuthCookie, stripAuthSetCookie } from "./portDispatcher.js";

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
// What the upstream answers with: the auth cookie on the parent domain and on
// another path, around one of its own.
const OWN = "theme=dark; Path=/";
const ALL = [`st_token=evil; Domain=${BASE}; Path=/`, OWN, "st_token=x; Path=/api"];
let upstreamSets: string[] = ALL;

beforeAll(async () => {
	upstream = http.createServer((req, res) => {
		seen.push(req.headers.cookie ?? null);
		res.setHeader("Set-Cookie", upstreamSets);
		res.end("ok");
	});
	upstreamWss = new WebSocketServer({ noServer: true });
	// A refused handshake written by hand: `ws`'s own refusal folds a list of
	// Set-Cookie into one comma-joined line.
	upstream.on("upgrade", (req, socket, head) => {
		if (req.url === "/reject") {
			const lines = upstreamSets.map((c) => `Set-Cookie: ${c}\r\n`).join("");
			socket.end(
				`HTTP/1.1 401 Unauthorized\r\n${lines}Content-Length: 0\r\nConnection: close\r\n\r\n`,
			);
			return;
		}
		upstreamWss.handleUpgrade(req, socket, head, (ws) => upstreamWss.emit("connection", ws, req));
	});
	upstreamWss.on("headers", (headers) => {
		for (const c of upstreamSets) headers.push(`Set-Cookie: ${c}`);
	});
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
	upstreamSets = ALL;
});

function host(): string {
	return `p${upstreamPort}-${SID}.${BASE}`;
}

type Answer = { status: number; setCookie: string[] | undefined };

function httpGet(cookie: string): Promise<Answer> {
	return new Promise((resolve, reject) => {
		const req = http.request(
			{ host: "127.0.0.1", port: serverPort, path: "/", headers: { host: host(), cookie } },
			(res) => {
				res.resume();
				res.on("end", () =>
					resolve({ status: res.statusCode ?? 0, setCookie: res.headers["set-cookie"] }),
				);
			},
		);
		req.on("error", reject);
		req.end();
	});
}

function wsOpen(cookie: string): Promise<{ msg: string; setCookie: string[] | undefined }> {
	return new Promise((resolve, reject) => {
		const ws = new WebSocket(`ws://127.0.0.1:${serverPort}/`, {
			headers: { host: host(), cookie },
		});
		let setCookie: string[] | undefined;
		ws.on("upgrade", (res) => {
			setCookie = res.headers["set-cookie"];
		});
		ws.on("message", (data) => {
			ws.close();
			resolve({ msg: data.toString(), setCookie });
		});
		ws.on("error", reject);
	});
}

/** A handshake the upstream refuses: its non-101 answer goes through another path of http-proxy. */
function wsRefused(cookie: string): Promise<Answer> {
	return new Promise((resolve, reject) => {
		const ws = new WebSocket(`ws://127.0.0.1:${serverPort}/reject`, {
			headers: { host: host(), cookie },
		});
		ws.on("unexpected-response", (_req, res) => {
			resolve({ status: res.statusCode ?? 0, setCookie: res.headers["set-cookie"] });
			res.resume();
			ws.terminate();
		});
		ws.on("open", () => reject(new Error("opened")));
		ws.on("error", () => {});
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
		expect((await httpGet("a=1; st_token=good; b=2")).status).toBe(200);
		expect(seen).toEqual(["a=1; b=2"]);
	});

	it("HTTP: with st_token the only cookie, the Cookie header disappears", async () => {
		expect((await httpGet("st_token=good")).status).toBe(200);
		expect(seen).toEqual([null]);
	});

	it("WS: the upstream gets the other cookies, never st_token", async () => {
		expect((await wsOpen("st_token=good; theme=dark")).msg).toBe("hi");
		expect(seen).toEqual(["theme=dark"]);
	});

	it("WS: with st_token the only cookie, the Cookie header disappears", async () => {
		expect((await wsOpen("st_token=good")).msg).toBe("hi");
		expect(seen).toEqual([null]);
	});

	it("the upstream's Set-Cookie of st_token never reaches the browser, any Domain/Path; its own cookies do", async () => {
		expect((await httpGet("st_token=good")).setCookie).toEqual([OWN]);
		expect((await wsOpen("st_token=good")).setCookie).toEqual([OWN]);
		expect(await wsRefused("st_token=good")).toEqual({ status: 401, setCookie: [OWN] });
	});

	it("with only st_token set by the upstream, no Set-Cookie at all", async () => {
		upstreamSets = [`st_token=evil; Domain=${BASE}`];
		expect((await httpGet("st_token=good")).setCookie).toBeUndefined();
		expect((await wsOpen("st_token=good")).setCookie).toBeUndefined();
		expect(await wsRefused("st_token=good")).toEqual({ status: 401, setCookie: undefined });
	});
});

describe("stripAuthSetCookie", () => {
	it("keys on the cookie's name only, exact and case-sensitive", () => {
		const h = {
			"set-cookie": [
				"st_token=a",
				" st_token =b; Path=/",
				"ST_TOKEN=c",
				"my_st_token=d",
				"x=st_token=e",
			],
		};
		stripAuthSetCookie(h);
		expect(h["set-cookie"]).toEqual(["ST_TOKEN=c", "my_st_token=d", "x=st_token=e"]);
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
