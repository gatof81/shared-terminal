/**
 * routes.ports.test.ts — PATCH /sessions/:id/ports route tests (#190 live edit).
 *
 * Pins the owner-gated live edit of the exposed-port set: validation
 * (strict shape, count cap, uniqueness), the privileged-port gate (a < 1024
 * port needs the session to have been created with allowPrivilegedPorts),
 * and the persist-then-apply flow (writes `ports_json`, rewrites
 * `sessions_port_mappings`). Mocking pattern mirrors `routes.start.test.ts`:
 * stub `./auth.js` + `./db.js`, exercise the express app over a real socket.
 */

import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const authStubs = vi.hoisted(() => ({
	requireAuth: (req: { userId?: string }, _res: unknown, next: () => void) => {
		req.userId = "u1";
		next();
	},
	requireAdmin: (req: { userId?: string }, _res: unknown, next: () => void) => {
		req.userId = "u1";
		next();
	},
	AUTH_COOKIE_NAME: "st_token",
	setAuthCookie: vi.fn(),
	clearAuthCookie: vi.fn(),
	extractTokenFromCookieHeader: vi.fn(() => null),
	verifyJwt: vi.fn(() => null),
	hasAnyUsers: vi.fn(async () => true),
	registerUser: vi.fn(),
	loginUser: vi.fn(),
	listInvites: vi.fn(async () => [] as unknown[]),
	createInvite: vi.fn(),
	revokeInvite: vi.fn(),
	InvalidCredentialsError: class extends Error {},
	UsernameTakenError: class extends Error {},
	InviteRequiredError: class extends Error {},
	InviteQuotaExceededError: class extends Error {},
}));
vi.mock("./auth.js", () => authStubs);

const dbStubs = vi.hoisted(() => ({
	dbQuery: vi.fn(async () => ({
		results: [] as unknown[],
		success: true as const,
		meta: { changes: 0, duration: 0, last_row_id: 0 },
	})),
}));
vi.mock("./db.js", () => dbStubs);

import type { BootstrapBroadcaster } from "./bootstrap.js";
import type { DockerManager } from "./dockerManager.js";
import { buildRouter } from "./routes.js";
import { sessionLifecycleLock } from "./sessionLifecycleLock.js";
import type { SessionManager } from "./sessionManager.js";
import { ForbiddenError } from "./sessionManager.js";
import type { SessionMeta } from "./types.js";

function makeMeta(overrides: Partial<SessionMeta> = {}): SessionMeta {
	return {
		sessionId: "sess-1",
		userId: "u1",
		name: "test",
		status: "running",
		containerId: "container-abc",
		containerName: "st-sess-1",
		cols: 80,
		rows: 24,
		envVars: {},
		createdAt: new Date(),
		lastConnectedAt: null,
		...overrides,
	};
}

function makeFakeSessions(opts: { assertFn?: () => Promise<SessionMeta> } = {}): {
	sessions: SessionManager;
	assertSpy: ReturnType<typeof vi.fn>;
} {
	const meta = makeMeta();
	// #admin-operate: GET /ports gates on assertCanObserve, PATCH /ports on
	// assertCanOperate — both return meta. One spy stands in for whichever
	// the route under test calls; default resolves to the owner meta, the
	// 403 test overrides it to throw.
	const assertSpy = vi.fn(opts.assertFn ?? (async () => meta));
	const sessions = {
		assertCanObserve: assertSpy,
		assertCanOperate: assertSpy,
		get: vi.fn(async () => meta),
	} as unknown as SessionManager;
	return { sessions, assertSpy };
}

let server: http.Server | null = null;
let baseUrl = "";

afterEach(async () => {
	if (server) {
		await new Promise<void>((resolve, reject) => {
			server?.close((e) => (e ? reject(e) : resolve()));
		});
		server = null;
	}
});

async function spinUp(sessions: SessionManager, portProxyBaseDomain: string | null = null) {
	const docker = {
		getUploadTmpDir: () => "/tmp/shared-terminal-test-uploads",
	} as unknown as DockerManager;
	const broadcaster = {} as BootstrapBroadcaster;
	const router = buildRouter(
		sessions,
		docker,
		broadcaster,
		{
			login: { ipMax: 1000, ipWindowMs: 60_000, usernameMax: 1000, usernameWindowMs: 60_000 },
			register: { ipMax: 1000, ipWindowMs: 60_000 },
			invitesCreate: { ipMax: 1000, ipWindowMs: 60_000 },
			invitesList: { ipMax: 1000, ipWindowMs: 60_000 },
			invitesRevoke: { ipMax: 1000, ipWindowMs: 60_000 },
			fileUpload: { ipMax: 1000, ipWindowMs: 60_000 },
			logout: { ipMax: 1000, ipWindowMs: 60_000 },
			authStatus: { ipMax: 1000, ipWindowMs: 60_000 },
			adminStats: { ipMax: 1000, ipWindowMs: 60_000 },
			adminAction: { ipMax: 1000, ipWindowMs: 60_000 },
			exec: { ipMax: 1000, ipWindowMs: 60_000 },
		},
		undefined,
		{ portProxyBaseDomain },
	);
	const app = express();
	app.use(express.json());
	app.use("/api", router);
	const s = http.createServer(app);
	server = s;
	await new Promise<void>((resolve) => s.listen(0, "127.0.0.1", resolve));
	const { port } = s.address() as AddressInfo;
	baseUrl = `http://127.0.0.1:${port}`;
}

function patchPorts(body: unknown): Promise<Response> {
	return fetch(`${baseUrl}/api/sessions/sess-1/ports`, {
		method: "PATCH",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
}

describe("PATCH /sessions/:id/ports", () => {
	beforeEach(() => {
		dbStubs.dbQuery.mockReset();
		dbStubs.dbQuery.mockResolvedValue({
			results: [],
			success: true,
			meta: { changes: 0, duration: 0, last_row_id: 0 },
		});
	});

	it("persists ports_json and rewrites the runtime mappings, returning the meta (200)", async () => {
		const { sessions } = makeFakeSessions();
		await spinUp(sessions);

		const res = await patchPorts({
			ports: [
				{ container: 3000, public: false },
				{ container: 8080, public: true },
			],
		});
		expect(res.status).toBe(200);
		const calls = dbStubs.dbQuery.mock.calls as Array<[string, unknown[]]>;
		// updatePorts writes ports_json…
		const updatePortsCall = calls.find((c) => /UPDATE session_configs SET ports_json/.test(c[0]));
		expect(updatePortsCall?.[1]?.[0]).toBe(
			JSON.stringify([
				{ container: 3000, public: false },
				{ container: 8080, public: true },
			]),
		);
		// …and setPortMappings rewrites the rows (host_port vestigial = container port).
		const inserts = calls.filter((c) => /^INSERT INTO sessions_port_mappings/.test(c[0]));
		expect(inserts.map((c) => c[1])).toEqual([
			["sess-1", 3000, 3000, 0],
			["sess-1", 8080, 8080, 1],
		]);
	});

	it("closing all ports persists '[]' and clears the mappings (DELETE, no INSERT)", async () => {
		const { sessions } = makeFakeSessions();
		await spinUp(sessions);

		const res = await patchPorts({ ports: [] });
		expect(res.status).toBe(200);
		const calls = dbStubs.dbQuery.mock.calls as Array<[string, unknown[]]>;
		const updatePortsCall = calls.find((c) => /UPDATE session_configs SET ports_json/.test(c[0]));
		expect(updatePortsCall?.[1]?.[0]).toBe("[]");
		expect(calls.some((c) => /^DELETE FROM sessions_port_mappings/.test(c[0]))).toBe(true);
		expect(calls.some((c) => /^INSERT INTO sessions_port_mappings/.test(c[0]))).toBe(false);
	});

	it("rejects a privileged port (<1024) when the session lacks allowPrivilegedPorts (400)", async () => {
		// Default database stub returns no session_configs row → getSessionConfig
		// is null → allowPrivilegedPorts is not true → privileged port is
		// rejected, and no mapping write happens.
		const { sessions } = makeFakeSessions();
		await spinUp(sessions);

		const res = await patchPorts({ ports: [{ container: 80, public: true }] });
		expect(res.status).toBe(400);
		const body = (await res.json()) as { error: string };
		expect(body.error).toMatch(/privileged/i);
		const calls = dbStubs.dbQuery.mock.calls as Array<[string, unknown[]]>;
		expect(calls.some((c) => /sessions_port_mappings/.test(c[0]))).toBe(false);
	});

	it("allows a privileged port when the session was created with allowPrivilegedPorts", async () => {
		const { sessions } = makeFakeSessions();
		await spinUp(sessions);
		// getSessionConfig (the SELECT after assertOwnedBy) returns a row
		// with the toggle on. Other queries fall back to the default stub.
		dbStubs.dbQuery.mockResolvedValueOnce({
			results: [{ session_id: "sess-1", ports_json: null, allow_privileged_ports: 1 }],
			success: true,
			meta: { changes: 0, duration: 0, last_row_id: 0 },
		});

		const res = await patchPorts({ ports: [{ container: 80, public: true }] });
		expect(res.status).toBe(200);
		const inserts = (dbStubs.dbQuery.mock.calls as Array<[string, unknown[]]>).filter((c) =>
			/^INSERT INTO sessions_port_mappings/.test(c[0]),
		);
		expect(inserts.map((c) => c[1])).toEqual([["sess-1", 80, 80, 1]]);
	});

	it("rejects a duplicate container port (400) before touching the session", async () => {
		const { sessions, assertSpy } = makeFakeSessions();
		await spinUp(sessions);

		const res = await patchPorts({
			ports: [
				{ container: 3000, public: false },
				{ container: 3000, public: true },
			],
		});
		expect(res.status).toBe(400);
		const body = (await res.json()) as { error: string };
		expect(body.error).toMatch(/duplicate/i);
		// Validation runs before the ownership check / any database work.
		expect(assertSpy).not.toHaveBeenCalled();
	});

	it("rejects an unknown body key (strict schema, 400)", async () => {
		const { sessions } = makeFakeSessions();
		await spinUp(sessions);
		const res = await patchPorts({ ports: [{ container: 3000, public: false }], extra: 1 });
		expect(res.status).toBe(400);
	});

	it("rejects more than MAX_PORTS entries (400)", async () => {
		const { sessions } = makeFakeSessions();
		await spinUp(sessions);
		const ports = Array.from({ length: 21 }, (_, i) => ({ container: 3000 + i, public: false }));
		const res = await patchPorts({ ports });
		expect(res.status).toBe(400);
	});

	it("returns 403 for a session the caller does not own, with no mapping writes", async () => {
		const { sessions } = makeFakeSessions({
			assertFn: async () => {
				throw new ForbiddenError("not yours");
			},
		});
		await spinUp(sessions);

		const res = await patchPorts({ ports: [{ container: 3000, public: false }] });
		expect(res.status).toBe(403);
		const calls = dbStubs.dbQuery.mock.calls as Array<[string, unknown[]]>;
		expect(calls.some((c) => /sessions_port_mappings/.test(c[0]))).toBe(false);
	});

	it("allows an admin to edit a FOREIGN session's ports (#admin-operate)", async () => {
		// assertCanOperate resolves to a meta owned by someone else — the
		// operate tier's admin grant. The route must proceed (200) and write
		// the mappings, proving it honors owner-OR-admin, not owner-only.
		const { sessions } = makeFakeSessions({
			assertFn: async () => makeMeta({ userId: "someone-else" }),
		});
		await spinUp(sessions);

		const res = await patchPorts({ ports: [{ container: 3000, public: false }] });
		expect(res.status).toBe(200);
		const calls = dbStubs.dbQuery.mock.calls as Array<[string, unknown[]]>;
		expect(calls.some((c) => /UPDATE session_configs SET ports_json/.test(c[0]))).toBe(true);
	});
});

// Reachability of the GET editor endpoint (#190d) — this was previously
// untested (only PATCH was), which is why a route-registration regression
// could ship silently.
// A start/stop rewrites or clears the mappings under the session lifecycle
// lock; an edit must never land in between.
describe("PATCH /sessions/:id/ports under the session lifecycle lock", () => {
	const writes = () =>
		(dbStubs.dbQuery.mock.calls as Array<[string, unknown[]]>).filter((c) =>
			/^(UPDATE session_configs SET ports_json|DELETE FROM sessions_port_mappings|INSERT INTO sessions_port_mappings)/.test(
				c[0],
			),
		);
	beforeEach(() => {
		dbStubs.dbQuery.mockReset();
		dbStubs.dbQuery.mockResolvedValue({
			results: [],
			success: true,
			meta: { changes: 0, duration: 0, last_row_id: 0 },
		});
	});
	it("behind a start holding the lock: waits, writes nothing meanwhile, then applies", async () => {
		const { sessions } = makeFakeSessions();
		await spinUp(sessions);
		let release!: () => void;
		const held = sessionLifecycleLock.run(
			"sess-1",
			"start",
			() =>
				new Promise<void>((r) => {
					release = r;
				}),
		);
		const pending = patchPorts({ ports: [{ container: 3000, public: false }] });
		await new Promise((r) => setTimeout(r, 150));
		expect(sessionLifecycleLock.queued("sess-1")).toBe(1);
		expect(writes()).toEqual([]);
		release();
		await held;
		expect((await pending).status).toBe(200);
		expect(writes().map((c) => c[0].split(" ")[0])).toEqual(["UPDATE", "DELETE", "INSERT"]);
	});

	it("the session deleted while the edit waits ⇒ 404, nothing written", async () => {
		const { sessions } = makeFakeSessions();
		await spinUp(sessions);
		let release!: () => void;
		const held = sessionLifecycleLock.run(
			"sess-1",
			"delete",
			() =>
				new Promise<void>((r) => {
					release = r;
				}),
		);
		const pending = patchPorts({ ports: [] });
		await new Promise((r) => setTimeout(r, 100));
		(sessions.get as ReturnType<typeof vi.fn>).mockResolvedValue(null);
		release();
		await held;
		const res = await pending;
		expect([res.status, await res.json()]).toEqual([404, { error: "Session not found" }]);
		expect(writes()).toEqual([]);
	});
});

describe("GET /sessions/:id/ports (reachability)", () => {
	it("is reachable through the full buildRouter and returns 200 for the owner", async () => {
		const { sessions } = makeFakeSessions();
		await spinUp(sessions);
		const res = await fetch(`${baseUrl}/api/sessions/sess-1/ports`);
		expect(res.status).toBe(200);
		const body = (await res.json()) as { ports: unknown[]; allowPrivilegedPorts: boolean };
		expect(Array.isArray(body.ports)).toBe(true);
		expect(typeof body.allowPrivilegedPorts).toBe("boolean");
	});
});

describe("GET /sessions/:id/ports — url per port (#149)", () => {
	const SID = "0f8b2c1e-3a4d-4e5f-8a9b-0c1d2e3f4a5b";
	beforeEach(() => {
		dbStubs.dbQuery.mockReset();
		dbStubs.dbQuery.mockResolvedValue({
			results: [
				{
					session_id: SID,
					ports_json: JSON.stringify([
						{ container: 20074, public: false },
						{ container: 3000, public: true },
					]),
					allow_privileged_ports: 0,
				},
			],
			success: true,
			meta: { changes: 0, duration: 0, last_row_id: 0 },
		});
	});

	function sessionsFor(sid: string): SessionManager {
		const meta = makeMeta({ sessionId: sid });
		return { assertCanObserve: vi.fn(async () => meta) } as unknown as SessionManager;
	}

	it("answers each declared port's dispatcher URL when the base domain is set", async () => {
		await spinUp(sessionsFor(SID), "tunnel.example.com");
		const res = await fetch(`${baseUrl}/api/sessions/${SID}/ports`);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			ports: [
				{ container: 20074, public: false, url: `https://p20074-${SID}.tunnel.example.com` },
				{ container: 3000, public: true, url: `https://p3000-${SID}.tunnel.example.com` },
			],
			allowPrivilegedPorts: false,
		});
	});

	it("answers url: null for every port when PORT_PROXY_BASE_DOMAIN is unset, and no base domain anywhere", async () => {
		await spinUp(sessionsFor(SID), null);
		const res = await fetch(`${baseUrl}/api/sessions/${SID}/ports`);
		const body = (await res.json()) as { ports: Array<{ url: unknown }> };
		expect(body.ports.map((p) => p.url)).toEqual([null, null]);
		expect(JSON.stringify(body)).not.toMatch(/tunnel|example/);
	});
});
