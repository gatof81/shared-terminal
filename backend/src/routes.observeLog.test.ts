/**
 * routes.observeLog.test.ts — REST integration for the two observe-log
 * routes (#201d):
 *   - `GET /api/sessions/:id/observe-log` (auth + `assertCanObserve`)
 *   - `GET /api/admin/observe-log` (admin-only)
 *
 * Pins the wire shape (Date → ISO, includes/excludes ownerUsername),
 * the auth gates, and the error-mapping. Mocks `observeLog.ts` at
 * the module boundary so the route's serializer + auth wiring is
 * exercised without driving the database (unit-level database call shapes live in
 * `observeLog.test.ts`).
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
	requireAdmin: vi.fn((req: { userId?: string }, _res: unknown, next: () => void) => {
		req.userId = "u1";
		next();
	}),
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
	InvalidCredentialsError: class extends Error {
		constructor() {
			super("invalid");
		}
	},
	UsernameTakenError: class extends Error {
		constructor() {
			super("taken");
		}
	},
	InviteRequiredError: class extends Error {
		constructor() {
			super("invite required");
		}
	},
	InviteQuotaExceededError: class extends Error {
		constructor() {
			super("invite quota");
		}
	},
}));
vi.mock("./auth.js", () => authStubs);

const dbStubs = vi.hoisted(() => ({
	dbQuery: vi.fn(async () => ({
		results: [] as unknown[],
		success: true as const,
		meta: { changes: 0, duration: 0, last_row_id: 0 },
	})),
	getDbCallsSinceBoot: vi.fn(() => 0),
	__resetDbCallsForTests: vi.fn(),
}));
vi.mock("./db.js", () => dbStubs);

// Mock the observeLog module so we drive route assertions on the
// serializer + auth-gate logic without going through the database.
const observeLogStubs = vi.hoisted(() => ({
	listForSession: vi.fn(async () => [] as unknown[]),
	listAll: vi.fn(async () => [] as unknown[]),
	recordObserveStart: vi.fn(async () => "log-uuid"),
	recordObserveEnd: vi.fn(async () => undefined),
	OBSERVE_LOG_LIMIT: 500,
}));
vi.mock("./observeLog.js", () => observeLogStubs);

import type { BootstrapBroadcaster } from "./bootstrap.js";
import type { DockerManager } from "./dockerManager.js";
import { __resetDispatcherStatsForTests } from "./portDispatcher.js";
import { buildRouter } from "./routes.js";
import { ForbiddenError, NotFoundError, type SessionManager } from "./sessionManager.js";

let server: http.Server | null = null;
let baseUrl = "";

const fakeAssertCanObserve = vi.fn();
// #300: the idle-bump middleware only mounts when an idleSweeper is wired,
// so the bump-skip regression tests below need a stub to assert against.
const idleSweeperStub = {
	bump: vi.fn(),
	forget: vi.fn(),
};

afterEach(async () => {
	if (server) {
		await new Promise<void>((resolve, reject) => {
			server?.close((e) => (e ? reject(e) : resolve()));
		});
		server = null;
	}
	authStubs.requireAdmin.mockReset();
	authStubs.requireAdmin.mockImplementation((req, _res, next) => {
		(req as { userId?: string }).userId = "u1";
		next();
	});
	fakeAssertCanObserve.mockReset();
	idleSweeperStub.bump.mockReset();
	idleSweeperStub.forget.mockReset();
});

async function spinUp(): Promise<void> {
	const sessions = {
		assertCanObserve: fakeAssertCanObserve,
		countByStatus: vi.fn(async () => ({ running: 0, stopped: 0, terminated: 0, failed: 0 })),
	} as unknown as SessionManager;
	const docker = {
		getUploadTmpDir: () => "/tmp/shared-terminal-test-uploads",
		getReconcileStats: () => ({
			lastRunAt: null,
			sessionsCheckedSinceBoot: 0,
			errorsSinceBoot: 0,
		}),
		// GET /sessions/:id/tabs reads this; the #300 bump-skip tests below
		// exercise the tabs route too.
		listTabs: vi.fn(async () => [] as unknown[]),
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
		idleSweeperStub,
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

// ── GET /api/sessions/:id/observe-log ───────────────────────────────────────

describe("GET /api/sessions/:id/observe-log", () => {
	beforeEach(() => {
		__resetDispatcherStatsForTests();
		observeLogStubs.listForSession.mockReset();
		observeLogStubs.listForSession.mockResolvedValue([]);
	});

	it("returns the serialised log when assertCanObserve passes (owner/admin/lead)", async () => {
		fakeAssertCanObserve.mockResolvedValueOnce({
			sessionId: "s-1",
			userId: "u-owner",
			status: "running",
		});
		observeLogStubs.listForSession.mockResolvedValueOnce([
			{
				id: "log-1",
				observerUserId: "u-lead",
				observerUsername: "alice",
				sessionId: "s-1",
				ownerUserId: "u-owner",
				startedAt: new Date("2026-05-12T10:00:00Z"),
				endedAt: new Date("2026-05-12T10:05:00Z"),
			},
			{
				id: "log-2",
				observerUserId: "u-lead",
				observerUsername: "alice",
				sessionId: "s-1",
				ownerUserId: "u-owner",
				startedAt: new Date("2026-05-12T09:00:00Z"),
				endedAt: null,
			},
		]);
		await spinUp();
		const res = await fetch(`${baseUrl}/api/sessions/s-1/observe-log`);
		expect(res.status).toBe(200);
		const body = (await res.json()) as Array<{
			id: string;
			observerUsername: string;
			startedAt: string;
			endedAt: string | null;
		}>;
		expect(body).toHaveLength(2);
		expect(body[0]?.id).toBe("log-1");
		expect(body[0]?.observerUsername).toBe("alice");
		expect(body[0]?.startedAt).toBe("2026-05-12T10:00:00.000Z");
		expect(body[0]?.endedAt).toBe("2026-05-12T10:05:00.000Z");
		// In-progress observers surface endedAt: null so the owner's UI
		// can render "still watching." This is the live-view contract
		// the audit trail was added for in the first place.
		expect(body[1]?.endedAt).toBeNull();
	});

	it("returns 404 when assertCanObserve throws NotFoundError", async () => {
		fakeAssertCanObserve.mockRejectedValueOnce(new NotFoundError());
		await spinUp();
		const res = await fetch(`${baseUrl}/api/sessions/s-missing/observe-log`);
		expect(res.status).toBe(404);
		// listForSession should NOT have been called — auth fired first.
		expect(observeLogStubs.listForSession).not.toHaveBeenCalled();
	});

	it("returns 403 when assertCanObserve throws ForbiddenError", async () => {
		// A user who's neither owner, admin, nor lead of any group
		// containing the owner — auth must reject BEFORE the log is
		// fetched, otherwise the route would leak existence via
		// "session exists but you can't observe it" vs "session doesn't
		// exist." The 403/404 split mirrors `assertCanObserve`'s
		// existing shape; both are the right answer at the route layer.
		fakeAssertCanObserve.mockRejectedValueOnce(new ForbiddenError());
		await spinUp();
		const res = await fetch(`${baseUrl}/api/sessions/s-1/observe-log`);
		expect(res.status).toBe(403);
		expect(observeLogStubs.listForSession).not.toHaveBeenCalled();
	});

	it("returns 500 when the log fetch throws after a successful auth", async () => {
		fakeAssertCanObserve.mockResolvedValueOnce({
			sessionId: "s-1",
			userId: "u-owner",
			status: "running",
		});
		observeLogStubs.listForSession.mockRejectedValueOnce(new Error("database transient"));
		await spinUp();
		const res = await fetch(`${baseUrl}/api/sessions/s-1/observe-log`);
		expect(res.status).toBe(500);
	});

	it("returns an empty array for a session that's never been observed", async () => {
		fakeAssertCanObserve.mockResolvedValueOnce({
			sessionId: "s-1",
			userId: "u-owner",
			status: "running",
		});
		// listForSession default mock returns [].
		await spinUp();
		const res = await fetch(`${baseUrl}/api/sessions/s-1/observe-log`);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual([]);
	});

	// #300 regression: a non-owner observer (admin / group-lead) gets a
	// 200 here, which would otherwise trip the idle-bump middleware and
	// keep the OWNER's session alive forever — defeating idle auto-stop.
	it("does NOT bump the idle sweeper when a non-owner observes (#300)", async () => {
		// caller is "u1" (requireAuth stub); owner is "u-owner".
		fakeAssertCanObserve.mockResolvedValueOnce({
			sessionId: "s-1",
			userId: "u-owner",
			status: "running",
		});
		await spinUp();
		const res = await fetch(`${baseUrl}/api/sessions/s-1/observe-log`);
		expect(res.status).toBe(200);
		await res.text();
		// Deterministically flush past the queued res.on("finish") callback
		// (a setImmediate yields after the current I/O callbacks) rather than
		// a fixed delay, which could false-pass under CI load. If a broken
		// impl bumped, it would have run by now.
		await new Promise((r) => setImmediate(r));
		expect(idleSweeperStub.bump).not.toHaveBeenCalled();
	});

	it("DOES bump the idle sweeper when the owner reads their own observe-log (#300)", async () => {
		// caller "u1" is also the owner — their activity legitimately
		// keeps the session alive.
		fakeAssertCanObserve.mockResolvedValueOnce({
			sessionId: "s-1",
			userId: "u1",
			status: "running",
		});
		await spinUp();
		const res = await fetch(`${baseUrl}/api/sessions/s-1/observe-log`);
		expect(res.status).toBe(200);
		await res.text();
		await vi.waitFor(() => {
			expect(idleSweeperStub.bump).toHaveBeenCalledWith("s-1");
		});
	});
});

// ── GET /api/sessions/:id/tabs idle-bump (#300) ─────────────────────────────
// The observe UI polls the tab list at the same cadence as the log, so the
// same skipIdleBump guard applies to this route. Mirrors the observe-log
// cases above so a regression on the tabs guard is caught independently.

describe("GET /api/sessions/:id/tabs idle-bump (#300)", () => {
	beforeEach(() => {
		__resetDispatcherStatsForTests();
	});

	it("does NOT bump the idle sweeper when a non-owner reads the tab list", async () => {
		// caller "u1" (requireAuth stub); owner "u-owner".
		fakeAssertCanObserve.mockResolvedValueOnce({
			sessionId: "s-1",
			userId: "u-owner",
			status: "running",
		});
		await spinUp();
		const res = await fetch(`${baseUrl}/api/sessions/s-1/tabs`);
		expect(res.status).toBe(200);
		await res.text();
		// Deterministic flush past the queued finish callback — see the
		// observe-log non-owner case for why this beats a fixed delay.
		await new Promise((r) => setImmediate(r));
		expect(idleSweeperStub.bump).not.toHaveBeenCalled();
	});

	it("DOES bump the idle sweeper when the owner reads their own tab list", async () => {
		fakeAssertCanObserve.mockResolvedValueOnce({
			sessionId: "s-1",
			userId: "u1",
			status: "running",
		});
		await spinUp();
		const res = await fetch(`${baseUrl}/api/sessions/s-1/tabs`);
		expect(res.status).toBe(200);
		await res.text();
		await vi.waitFor(() => {
			expect(idleSweeperStub.bump).toHaveBeenCalledWith("s-1");
		});
	});
});

// ── GET /api/admin/observe-log ──────────────────────────────────────────────

describe("GET /api/admin/observe-log", () => {
	beforeEach(() => {
		__resetDispatcherStatsForTests();
		observeLogStubs.listAll.mockReset();
		observeLogStubs.listAll.mockResolvedValue([]);
	});

	it("returns the admin-shape log with ownerUsername + observerUsername inlined", async () => {
		observeLogStubs.listAll.mockResolvedValueOnce([
			{
				id: "log-1",
				observerUserId: "u-lead",
				observerUsername: "alice",
				sessionId: "s-1",
				ownerUserId: "u-owner",
				ownerUsername: "bob",
				startedAt: new Date("2026-05-12T10:00:00Z"),
				endedAt: null,
			},
		]);
		await spinUp();
		const res = await fetch(`${baseUrl}/api/admin/observe-log`);
		expect(res.status).toBe(200);
		const body = (await res.json()) as Array<{
			ownerUsername: string;
			observerUsername: string;
			endedAt: string | null;
		}>;
		expect(body).toHaveLength(1);
		expect(body[0]?.observerUsername).toBe("alice");
		expect(body[0]?.ownerUsername).toBe("bob");
		expect(body[0]?.endedAt).toBeNull();
	});

	it("returns 403 when requireAdmin denies the caller", async () => {
		authStubs.requireAdmin.mockImplementationOnce(
			(_req: unknown, res: { status: (code: number) => { json: (b: unknown) => void } }) => {
				res.status(403).json({ error: "Admin privileges required" });
			},
		);
		await spinUp();
		const res = await fetch(`${baseUrl}/api/admin/observe-log`);
		expect(res.status).toBe(403);
		// listAll should NOT have been called — admin gate fired first.
		expect(observeLogStubs.listAll).not.toHaveBeenCalled();
	});

	it("returns 500 when the underlying helper throws", async () => {
		observeLogStubs.listAll.mockRejectedValueOnce(new Error("database transient"));
		await spinUp();
		const res = await fetch(`${baseUrl}/api/admin/observe-log`);
		expect(res.status).toBe(500);
	});
});
