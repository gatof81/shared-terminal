/**
 * portDispatcher.unreachable.test.ts — «Nada escucha» page (#149).
 *
 * Drives the REAL dispatcher (real http-proxy, no proxy stub) over a real
 * socket at a port nothing listens on: `containerName` is `127.0.0.1`, so
 * the proxied connection is refused exactly as it is when a session's
 * process is not up (or bound to the container's localhost). Only a
 * private, authorised navigation gets the HTML page; a public port, a
 * `fetch` and a POST keep today's plain-text 502.
 */

import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
	createPortDispatcher,
	handleNavigationProxyError,
	makeHostParser,
	NOTHING_LISTENS_RETRY_SECONDS,
	nothingListensPage,
} from "./portDispatcher.js";
import { portUrl } from "./portMappings.js";

const SID = "0f8b2c1e-3a4d-4e5f-8a9b-0c1d2e3f4a5b";
const BASE = "tunnel.example.com";

let deadPort = 0;
let server: http.Server;
let serverPort = 0;
let isPublic = false;

beforeAll(async () => {
	// A port that was just free: bind, read, close — nothing listens there.
	const probe = http.createServer();
	await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
	deadPort = (probe.address() as AddressInfo).port;
	await new Promise<void>((r) => probe.close(() => r()));

	const dispatcher = createPortDispatcher({
		baseDomain: BASE,
		corsOrigins: [],
		lookupTarget: vi.fn(async () => ({ containerName: "127.0.0.1", isPublic, ownerUserId: "u1" })),
		verifyToken: vi.fn((t) => (t === "good" ? { sub: "u1", username: "owner" } : null)),
	});
	server = http.createServer((req, res) => dispatcher.middleware(req, res, () => res.end("next")));
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	serverPort = (server.address() as AddressInfo).port;
});

afterAll(async () => {
	await new Promise<void>((r) => server.close(() => r()));
});

function request(opts: {
	method?: string;
	accept?: string;
	cookie?: string;
}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
	return new Promise((resolve, reject) => {
		const req = http.request(
			{
				host: "127.0.0.1",
				port: serverPort,
				method: opts.method ?? "GET",
				path: "/app?x=1",
				headers: {
					host: `p${deadPort}-${SID}.${BASE}`,
					...(opts.accept ? { accept: opts.accept } : {}),
					...(opts.cookie ? { cookie: opts.cookie } : {}),
				},
			},
			(res) => {
				let body = "";
				res.setEncoding("utf8");
				res.on("data", (c) => {
					body += c;
				});
				res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
			},
		);
		req.on("error", reject);
		req.end();
	});
}

const NAV_ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

describe("dispatcher: target refuses the connection", () => {
	it("a private port's authorised navigation gets the «Nada escucha» page, still 502", async () => {
		isPublic = false;
		const res = await request({ accept: NAV_ACCEPT, cookie: "st_token=good" });
		expect(res.status).toBe(502);
		expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");
		expect(res.headers["content-security-policy"]).toBe(
			"default-src 'none'; style-src 'unsafe-inline'",
		);
		expect(res.headers["cache-control"]).toBe("no-store");
		expect(res.body).toContain(`Nada escucha en el puerto ${deadPort}`);
		expect(res.body).toContain('<a href="">Reintentar ya</a>');
		// Retries by itself without script: a fixed-interval refresh of the
		// same document (no URL in `content`), and says so in plain words.
		expect(res.body).toContain(
			`<meta http-equiv="refresh" content="${NOTHING_LISTENS_RETRY_SECONDS}">`,
		);
		expect(NOTHING_LISTENS_RETRY_SECONDS).toBeGreaterThanOrEqual(3);
		expect(res.body).toContain(
			`vuelve a intentarlo sola cada ${NOTHING_LISTENS_RETRY_SECONDS} segundos`,
		);
		expect(res.body.match(/http-equiv/g)).toHaveLength(1);
		// Nothing of the session but the port: no id, no path, no script.
		expect(res.body).not.toContain(SID);
		expect(res.body).not.toContain("/app");
		expect(res.body).not.toMatch(/<script|src=|https?:\/\//i);
	});

	it("a private port's fetch (Accept */*) keeps the plain-text 502", async () => {
		isPublic = false;
		const res = await request({ accept: "*/*", cookie: "st_token=good" });
		expect(res.status).toBe(502);
		expect(res.headers["content-type"]).toBe("text/plain");
		expect(res.body).toBe("Bad Gateway: target unreachable");
		expect(res.headers.refresh).toBeUndefined();
	});

	it("a private port's POST, even asking for HTML, keeps the plain-text 502", async () => {
		isPublic = false;
		const res = await request({ method: "POST", accept: NAV_ACCEPT, cookie: "st_token=good" });
		expect(res.status).toBe(502);
		expect(res.body).toBe("Bad Gateway: target unreachable");
		expect(res.headers.refresh).toBeUndefined();
	});

	it("a public port's navigation keeps the plain-text 502", async () => {
		isPublic = true;
		const res = await request({ accept: NAV_ACCEPT });
		expect(res.status).toBe(502);
		expect(res.headers["content-type"]).toBe("text/plain");
		expect(res.body).toBe("Bad Gateway: target unreachable");
		expect(res.headers.refresh).toBeUndefined();
	});

	it("an unauthenticated navigation to a private port is still 401 (the page is after authorize)", async () => {
		isPublic = false;
		const res = await request({ accept: NAV_ACCEPT });
		expect(res.status).toBe(401);
		expect(res.body).toBe("Unauthorized");
	});
});

describe("handleNavigationProxyError", () => {
	function fakeRes(headersSent = false) {
		const calls: {
			status?: number;
			headers?: Record<string, string>;
			body?: string;
			destroyed?: boolean;
		} = {};
		const res = {
			headersSent,
			statusCode: 200,
			writeHead(status: number, headers: Record<string, string>) {
				calls.status = status;
				calls.headers = headers;
			},
			end(body: string) {
				calls.body = body;
			},
			destroy() {
				calls.destroyed = true;
			},
		} as unknown as http.ServerResponse;
		return { res, calls };
	}
	const req = { headers: {}, method: "GET" } as unknown as http.IncomingMessage;

	it("a timeout (a process accepted and stalled) is not «nothing listens»: plain-text 502", () => {
		const { res, calls } = fakeRes();
		const err = Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
		handleNavigationProxyError(err, req, res, 3000);
		expect(calls.status).toBe(502);
		expect(calls.body).toBe("Bad Gateway: target unreachable");
		expect(calls.body).not.toContain("refresh");
	});

	it("after the response started it only tears down, like handleProxyError", () => {
		const { res, calls } = fakeRes(true);
		const err = Object.assign(new Error("refused"), { code: "ECONNREFUSED" });
		handleNavigationProxyError(err, req, res as unknown as http.ServerResponse & Duplex, 3000);
		expect(calls.status).toBeUndefined();
		expect(calls.destroyed).toBe(true);
	});

	it("the page carries only the integer port", () => {
		expect(nothingListensPage(20074)).toContain("Nada escucha en el puerto 20074");
	});
});

describe("portUrl", () => {
	it("builds exactly the host the dispatcher parses back", () => {
		const url = new URL(portUrl(BASE, 20074, SID.toUpperCase()));
		expect(url.protocol).toBe("https:");
		expect(makeHostParser(BASE)(url.host)).toEqual({ containerPort: 20074, sessionId: SID });
	});
});
