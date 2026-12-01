import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dbStubs = vi.hoisted(() => ({
	dbQuery: vi.fn(async () => ({
		results: [] as unknown[],
		success: true as const,
		meta: { changes: 0, duration: 0, last_row_id: 0 },
	})),
}));
vi.mock("./db.js", () => dbStubs);

// `runAsyncBootstrap` calls `getSessionConfig` at the top to load the
// repo + auth blob (#188 PR 188c). These tests target the orchestrator
// behaviour, not the config rehydration, so mock it to return null by
// default — that's the "no repo configured" branch, which is what
// every existing test was implicitly relying on.
const sessionConfigStubs = vi.hoisted(() => ({
	getSessionConfig: vi.fn(async () => null),
	// #277 — `bootstrap.ts` imports `decryptStoredEntries` to feed
	// `writeEnvFile`. Stub it as a plain-only passthrough so tests
	// using `type: "plain"` entries get the obvious `{ NAME: value }`
	// shape without dragging the real AES-GCM key material into the
	// test environment. Tests targeting the encryption boundary belong
	// in sessionConfig.test.ts where the real impl is in scope.
	decryptStoredEntries: vi.fn((entries: Array<{ type: string; name: string; value?: string }>) => {
		const out: Record<string, string> = {};
		for (const entry of entries) {
			if (entry.type === "plain") {
				out[entry.name] = entry.value ?? "";
			}
		}
		return out;
	}),
}));
vi.mock("./sessionConfig.js", () => sessionConfigStubs);

// `runCloneRepo` is the new step before postCreate. The default mock
// returns success+exit 0; tests that target the clone step override
// this per-case. Existing tests (postCreate-focused) inherit the
// success default so the clone step is effectively a no-op for them.
const cloneStubs = vi.hoisted(() => ({
	runCloneRepo: vi.fn(async () => ({ exitCode: 0 })),
}));
vi.mock("./bootstrap/cloneRepo.js", () => cloneStubs);

// #191 PR 191b — three new bootstrap stages. Same default-success
// shape as runCloneRepo so existing tests don't have to opt out.
const gitIdentityStubs = vi.hoisted(() => ({
	runGitIdentity: vi.fn(async () => ({ exitCode: 0 })),
}));
vi.mock("./bootstrap/gitIdentity.js", () => gitIdentityStubs);

const dotfilesStubs = vi.hoisted(() => ({
	runDotfiles: vi.fn(async () => ({ exitCode: 0 })),
}));
vi.mock("./bootstrap/dotfiles.js", () => dotfilesStubs);

const agentSeedStubs = vi.hoisted(() => ({
	runAgentSeed: vi.fn(async () => ({ exitCode: 0 })),
}));
vi.mock("./bootstrap/agentSeed.js", () => agentSeedStubs);

// #277 — writeEnvFile stage. Same default-success shape; the real
// module's own unit tests pin its escaping / argv-no-leak / etc.
const writeEnvFileStubs = vi.hoisted(() => ({
	runWriteEnvFile: vi.fn(async () => ({ exitCode: 0 })),
}));
vi.mock("./bootstrap/writeEnvFile.js", () => writeEnvFileStubs);

// #198 — port-readiness probes. Advisory post-success stage; default
// resolves so existing tests are unaffected (it's only invoked when the
// config carries a readiness-annotated port anyway).
const portReadinessStubs = vi.hoisted(() => ({
	runPortReadinessProbes: vi.fn(async () => undefined),
}));
vi.mock("./bootstrap/portReadiness.js", () => portReadinessStubs);

import {
	BootstrapBroadcaster,
	type BootstrapMessage,
	drainInFlightBootstraps,
	markBootstrapped,
	RUNTIME_READY_POLL_INTERVAL_MS,
	RUNTIME_READY_WAIT_CAP_MS,
	runAsyncBootstrap,
	waitForRuntimeReady,
} from "./bootstrap.js";
import { holdUntilBootstrapped, isBootstrapPending, onBootstrapReleased } from "./bootstrapHold.js";
import type { DockerManager } from "./dockerManager.js";
import type { SessionManager } from "./sessionManager.js";

beforeEach(() => {
	dbStubs.dbQuery.mockReset();
	sessionConfigStubs.getSessionConfig.mockReset();
	sessionConfigStubs.getSessionConfig.mockImplementation(async () => null);
	cloneStubs.runCloneRepo.mockReset();
	cloneStubs.runCloneRepo.mockImplementation(async () => ({ exitCode: 0 }));
	gitIdentityStubs.runGitIdentity.mockReset();
	gitIdentityStubs.runGitIdentity.mockImplementation(async () => ({ exitCode: 0 }));
	dotfilesStubs.runDotfiles.mockReset();
	dotfilesStubs.runDotfiles.mockImplementation(async () => ({ exitCode: 0 }));
	agentSeedStubs.runAgentSeed.mockReset();
	agentSeedStubs.runAgentSeed.mockImplementation(async () => ({ exitCode: 0 }));
	writeEnvFileStubs.runWriteEnvFile.mockReset();
	writeEnvFileStubs.runWriteEnvFile.mockImplementation(async () => ({ exitCode: 0 }));
	portReadinessStubs.runPortReadinessProbes.mockReset();
	portReadinessStubs.runPortReadinessProbes.mockImplementation(async () => undefined);
	// `decryptStoredEntries` is shared across tests asserting the
	// decrypt-gating invariant; clear its call log so each test sees
	// only its own invocations.
	sessionConfigStubs.decryptStoredEntries.mockClear();
});

describe("markBootstrapped", () => {
	it("issues a guarded UPDATE that only fires when bootstrapped_at IS NULL", async () => {
		dbStubs.dbQuery.mockResolvedValueOnce({
			results: [],
			success: true,
			meta: { changes: 1, duration: 0, last_row_id: 0 },
		});
		const won = await markBootstrapped("sess-1");
		expect(won).toBe(true);
		const [sql, params] = dbStubs.dbQuery.mock.calls[0]!;
		expect(sql).toMatch(/UPDATE session_configs/);
		expect(sql).toMatch(/SET bootstrapped_at/);
		// The IS NULL predicate is the lock — without it two concurrent
		// callers would both think they won. Asserting on the SQL shape
		// so a future caller can't drop the predicate by mistake.
		expect(sql).toMatch(/WHERE session_id = \? AND bootstrapped_at IS NULL/);
		expect(params).toEqual(["sess-1"]);
	});

	// Concurrent retry: two callers race on the same row, the slower
	// one's UPDATE finds bootstrapped_at already set, changes === 0,
	// we return false so the caller can skip a duplicate run.
	it("returns false when another caller already won the race", async () => {
		dbStubs.dbQuery.mockResolvedValueOnce({
			results: [],
			success: true,
			meta: { changes: 0, duration: 0, last_row_id: 0 },
		});
		const won = await markBootstrapped("sess-1");
		expect(won).toBe(false);
	});

	// No row at all (bare-create session, hook never configured) is
	// treated as the race-loser path: changes === 0, returns false. The
	// caller should never reach this method without a postCreateCmd, but
	// degrading rather than throwing keeps the runner code simple.
	it("returns false when no session_configs row exists", async () => {
		dbStubs.dbQuery.mockResolvedValueOnce({
			results: [],
			success: true,
			meta: { changes: 0, duration: 0, last_row_id: 0 },
		});
		const won = await markBootstrapped("sess-missing");
		expect(won).toBe(false);
	});

	it("propagates database errors instead of silently swallowing", async () => {
		dbStubs.dbQuery.mockRejectedValueOnce(new Error("database transient"));
		await expect(markBootstrapped("sess-1")).rejects.toThrow("database transient");
	});
});

// ── BootstrapBroadcaster (PR 185b2b) ──────────────────────────────────────

describe("BootstrapBroadcaster", () => {
	let broadcaster: BootstrapBroadcaster;
	let received: BootstrapMessage[];
	const flush = () => new Promise<void>((r) => setImmediate(r));

	beforeEach(() => {
		broadcaster = new BootstrapBroadcaster();
		received = [];
	});

	afterEach(() => {
		broadcaster.clearForTesting();
	});

	it("fans live broadcasts to all subscribers", async () => {
		const a: BootstrapMessage[] = [];
		const b: BootstrapMessage[] = [];
		broadcaster.subscribe("s1", (m) => a.push(m));
		broadcaster.subscribe("s1", (m) => b.push(m));
		await flush(); // microtask drains the (empty) replay queue

		broadcaster.broadcast("s1", "hello\n");
		expect(a).toEqual([{ type: "output", data: "hello\n" }]);
		expect(b).toEqual([{ type: "output", data: "hello\n" }]);
	});

	it("replays buffered output to a late subscriber", async () => {
		// Producer emits first; subscriber connects after.
		broadcaster.broadcast("s1", "early\n");
		broadcaster.subscribe("s1", (m) => received.push(m));
		await flush();
		expect(received).toEqual([{ type: "output", data: "early\n" }]);
	});

	it("delivers terminal message + buffered output to subscribers that joined after finish", async () => {
		broadcaster.broadcast("s1", "step1\n");
		broadcaster.finish("s1", { type: "done", success: true });
		broadcaster.subscribe("s1", (m) => received.push(m));
		await flush();
		expect(received).toEqual([
			{ type: "output", data: "step1\n" },
			{ type: "done", success: true },
		]);
	});

	it("ignores broadcasts after finish — runner shouldn't emit but if it does we don't surface stragglers", async () => {
		broadcaster.subscribe("s1", (m) => received.push(m));
		await flush();
		broadcaster.broadcast("s1", "before\n");
		broadcaster.finish("s1", { type: "fail", exitCode: 1 });
		broadcaster.broadcast("s1", "after\n");
		expect(received).toEqual([
			{ type: "output", data: "before\n" },
			{ type: "fail", exitCode: 1 },
		]);
	});

	it("unsubscribe stops further deliveries", async () => {
		const unsubscribe = broadcaster.subscribe("s1", (m) => received.push(m));
		await flush();
		unsubscribe();
		broadcaster.broadcast("s1", "after-unsub\n");
		expect(received).toEqual([]);
	});

	it("isolates per-session state — broadcast on s1 doesn't reach s2 listener", async () => {
		const onS1: BootstrapMessage[] = [];
		const onS2: BootstrapMessage[] = [];
		broadcaster.subscribe("s1", (m) => onS1.push(m));
		broadcaster.subscribe("s2", (m) => onS2.push(m));
		await flush();
		broadcaster.broadcast("s1", "x");
		expect(onS1).toEqual([{ type: "output", data: "x" }]);
		expect(onS2).toEqual([]);
	});
});

// ── runAsyncBootstrap (PR 185b2b) ─────────────────────────────────────────

describe("runAsyncBootstrap", () => {
	function makeFakes(): {
		sessions: SessionManager;
		docker: DockerManager;
		broadcaster: BootstrapBroadcaster;
		final: BootstrapMessage[];
		spies: {
			markFailed: ReturnType<typeof vi.fn>;
			kill: ReturnType<typeof vi.fn>;
			runPostCreate: ReturnType<typeof vi.fn>;
			runPostStart: ReturnType<typeof vi.fn>;
			setBootstrapLog: ReturnType<typeof vi.fn>;
		};
	} {
		const markFailed = vi.fn(async () => true);
		const kill = vi.fn(async () => undefined);
		const runPostCreate = vi.fn();
		const runPostStart = vi.fn(async () => undefined);
		// #274 — spy on bootstrap-log persistence so per-test assertions
		// can read back what was written.
		const setBootstrapLog = vi.fn(async () => undefined);
		// #198 — the readiness stage resolves the container name via
		// getOrThrow; a fixed fake keeps every test deterministic.
		const getOrThrow = vi.fn(async () => ({ containerName: "st-sess1" }));
		const sessions = { markFailed, setBootstrapLog, getOrThrow } as unknown as SessionManager;
		const docker = { kill, runPostCreate, runPostStart } as unknown as DockerManager;
		const broadcaster = new BootstrapBroadcaster();
		const final: BootstrapMessage[] = [];
		broadcaster.subscribe("sess-1", (m) => {
			if (m.type === "done" || m.type === "fail") final.push(m);
		});
		return {
			sessions,
			docker,
			broadcaster,
			final,
			spies: { markFailed, kill, runPostCreate, runPostStart, setBootstrapLog },
		};
	}

	const settle = () => new Promise<void>((r) => setImmediate(r));

	it("success path: streams output, marks bootstrapped, runs postStart, broadcasts done", async () => {
		const { sessions, docker, broadcaster, final, spies } = makeFakes();
		spies.runPostCreate.mockImplementation(
			async (_id: string, _cmd: string, onOutput: (s: string) => void) => {
				onOutput("step1\n");
				onOutput("step2\n");
				return { exitCode: 0 };
			},
		);
		dbStubs.dbQuery.mockResolvedValueOnce({
			results: [],
			success: true,
			meta: { changes: 1, duration: 0, last_row_id: 0 },
		});

		await runAsyncBootstrap(
			"sess-1",
			{ postCreateCmd: "npm install", postStartCmd: "npm run dev" },
			{ sessions, docker, broadcaster },
		);
		await settle();

		expect(spies.markFailed).not.toHaveBeenCalled();
		expect(spies.kill).not.toHaveBeenCalled();
		expect(spies.runPostStart).toHaveBeenCalledWith("sess-1", "npm run dev");
		// markBootstrapped fired the UPDATE on session_configs.
		expect(dbStubs.dbQuery).toHaveBeenCalled();
		expect(final).toEqual([{ type: "done", success: true }]);
	});

	// bootstrapHold.ts: an ACP runner held during the creation bootstrap is
	// released only once postCreate has finished, and a failed bootstrap
	// drops the hold without a release notification.
	it("holds the session until postCreate is done, then notifies once", async () => {
		const { sessions, docker, broadcaster, spies } = makeFakes();
		const released = vi.fn();
		const off = onBootstrapReleased(released);
		let pendingDuringPostCreate: boolean | null = null;
		spies.runPostCreate.mockImplementation(async () => {
			pendingDuringPostCreate = isBootstrapPending("sess-1");
			return { exitCode: 0 };
		});
		holdUntilBootstrapped("sess-1");
		await runAsyncBootstrap(
			"sess-1",
			{ postCreateCmd: "npm install" },
			{ sessions, docker, broadcaster },
		);
		off();
		expect(pendingDuringPostCreate).toBe(true);
		expect(isBootstrapPending("sess-1")).toBe(false);
		expect(released).toHaveBeenCalledTimes(1);
		expect(released).toHaveBeenCalledWith("sess-1");
	});

	it("a failed bootstrap drops the hold without notifying", async () => {
		const { sessions, docker, broadcaster, spies } = makeFakes();
		const released = vi.fn();
		const off = onBootstrapReleased(released);
		spies.runPostCreate.mockImplementation(async () => ({ exitCode: 1 }));
		holdUntilBootstrapped("sess-1");
		await runAsyncBootstrap(
			"sess-1",
			{ postCreateCmd: "false" },
			{ sessions, docker, broadcaster },
		);
		off();
		expect(isBootstrapPending("sess-1")).toBe(false);
		expect(released).not.toHaveBeenCalled();
	});

	// P3a (PROJECTS.md §6): a hard delete may have terminated the row before
	// the bootstrap failed. markFailed then changes nothing, and the kill
	// (idempotent, under the session lock) still runs.
	it("fail path on a row a delete already terminated: status kept, kill still runs, fail broadcast", async () => {
		const { sessions, docker, broadcaster, final, spies } = makeFakes();
		spies.markFailed.mockResolvedValue(false);
		spies.runPostCreate.mockImplementation(async () => ({ exitCode: 1 }));

		await runAsyncBootstrap(
			"sess-1",
			{ postCreateCmd: "false" },
			{ sessions, docker, broadcaster },
		);
		await settle();

		expect(spies.markFailed).toHaveBeenCalledWith("sess-1");
		expect(spies.kill).toHaveBeenCalledWith("sess-1");
		expect(final.map((m) => m.type)).toEqual(["fail"]);
	});

	// Round-5 of PR 185b2a settled the order: status flip BEFORE kill,
	// so reconcile never sees a (running, null) row that it would
	// silently promote to stopped. Same rule applies to the async runner.
	it("fail path: flips status to failed BEFORE kill, broadcasts fail with exitCode", async () => {
		const { sessions, docker, broadcaster, final, spies } = makeFakes();
		const order: string[] = [];
		spies.markFailed.mockImplementation(async () => {
			order.push("markFailed");
		});
		spies.kill.mockImplementation(async () => {
			order.push("kill");
		});
		spies.runPostCreate.mockImplementation(
			async (_id: string, _cmd: string, onOutput: (s: string) => void) => {
				onOutput("npm ERR! ENOENT\n");
				return { exitCode: 1 };
			},
		);

		await runAsyncBootstrap(
			"sess-1",
			{ postCreateCmd: "false" },
			{ sessions, docker, broadcaster },
		);
		await settle();

		expect(spies.markFailed).toHaveBeenCalledWith("sess-1");
		expect(spies.kill).toHaveBeenCalledWith("sess-1");
		// Ordering invariant — status flip lands BEFORE kill.
		expect(order).toEqual(["markFailed", "kill"]);
		expect(spies.runPostStart).not.toHaveBeenCalled();
		// #252: fail message includes the stage label so the frontend
		// can render an accurate error (rather than the legacy hard-
		// coded "postCreate hook failed").
		expect(final).toEqual([{ type: "fail", exitCode: 1, stage: "postCreate" }]);
	});

	it("throw path: runPostCreate throws → still flip + kill + broadcast fail with error", async () => {
		const { sessions, docker, broadcaster, final, spies } = makeFakes();
		spies.runPostCreate.mockRejectedValueOnce(new Error("docker daemon down"));

		await runAsyncBootstrap(
			"sess-1",
			{ postCreateCmd: "npm install" },
			{ sessions, docker, broadcaster },
		);
		await settle();

		expect(spies.markFailed).toHaveBeenCalledWith("sess-1");
		expect(spies.kill).toHaveBeenCalledWith("sess-1");
		expect(final).toHaveLength(1);
		expect(final[0]).toMatchObject({ type: "fail", exitCode: -1 });
	});

	// markBootstrapped failure on the success path is logged but not
	// terminal — the hook DID complete cleanly, the user's environment
	// is set up, the gate just couldn't be marked. A future restart
	// would re-attempt the gate atomically.
	it("markBootstrapped throws on success: still runs postStart + broadcasts done", async () => {
		const { sessions, docker, broadcaster, final, spies } = makeFakes();
		spies.runPostCreate.mockImplementation(async () => ({ exitCode: 0 }));
		dbStubs.dbQuery.mockRejectedValueOnce(new Error("database transient"));

		await runAsyncBootstrap(
			"sess-1",
			{ postCreateCmd: "npm install", postStartCmd: "npm run dev" },
			{ sessions, docker, broadcaster },
		);
		await settle();

		expect(spies.runPostStart).toHaveBeenCalledWith("sess-1", "npm run dev");
		expect(final).toEqual([{ type: "done", success: true }]);
	});

	// ── #188 PR 188c — clone step orchestration ─────────────────────────────

	// Step ordering invariant. The runner must clone BEFORE postCreate so
	// the user's hook can `cd` into the cloned repo or run `npm install`
	// inside it. A swap would break the documented contract.
	it("runs clone BEFORE postCreate when both are configured", async () => {
		const { sessions, docker, broadcaster, spies } = makeFakes();
		const order: string[] = [];
		// Stub a config row so the clone runner is invoked. Shape
		// matches SessionConfigRecord just enough — the runCloneRepo
		// mock doesn't read it.
		sessionConfigStubs.getSessionConfig.mockResolvedValueOnce({
			sessionId: "sess-1",
			repo: { url: "https://example.com/r", auth: "none" },
			bootstrappedAt: null,
		} as never);
		cloneStubs.runCloneRepo.mockImplementation(async () => {
			order.push("clone");
			return { exitCode: 0 };
		});
		spies.runPostCreate.mockImplementation(async () => {
			order.push("postCreate");
			return { exitCode: 0 };
		});

		await runAsyncBootstrap(
			"sess-1",
			{ postCreateCmd: "npm install", hasBootstrapConfig: true },
			{ sessions, docker, broadcaster },
		);
		await settle();

		expect(order).toEqual(["clone", "postCreate"]);
	});

	// PR #214 round 2 NIT: `hasBootstrapConfig: false` (or omitted) gates the
	// `getSessionConfig` database fetch. The pre-188c steady-state is
	// postCreate-only; that path must not pay for a repo database call
	// every session create.
	it("hasBootstrapConfig=false skips the getSessionConfig database fetch (no extra round-trip)", async () => {
		const { sessions, docker, broadcaster, spies } = makeFakes();
		spies.runPostCreate.mockImplementation(async () => ({ exitCode: 0 }));

		await runAsyncBootstrap(
			"sess-1",
			{ postCreateCmd: "npm install" /* hasBootstrapConfig omitted = false */ },
			{ sessions, docker, broadcaster },
		);
		await settle();

		expect(sessionConfigStubs.getSessionConfig).not.toHaveBeenCalled();
		expect(cloneStubs.runCloneRepo).not.toHaveBeenCalled();
		// #301: postCreate must receive the bootstrap cap's AbortSignal as
		// its 4th arg so the 10-min wall-clock timer can abort a hung hook.
		expect(spies.runPostCreate).toHaveBeenCalledWith(
			"sess-1",
			"npm install",
			expect.any(Function),
			expect.any(AbortSignal),
		);
	});

	// A non-zero clone exit must hard-fail the session via the SAME
	// status-flip-before-kill path that postCreate uses. Without this,
	// a failed clone would leave a dangling container the reconcile
	// loop would silently promote to stopped.
	it("fail path: clone non-zero exit flips status, kills, broadcasts fail (postCreate not run)", async () => {
		const { sessions, docker, broadcaster, final, spies } = makeFakes();
		const order: string[] = [];
		spies.markFailed.mockImplementation(async () => {
			order.push("markFailed");
		});
		spies.kill.mockImplementation(async () => {
			order.push("kill");
		});
		sessionConfigStubs.getSessionConfig.mockResolvedValueOnce({
			sessionId: "sess-1",
			repo: { url: "https://example.com/r", auth: "none" },
			bootstrappedAt: null,
		} as never);
		cloneStubs.runCloneRepo.mockImplementation(async () => ({ exitCode: 128 }));

		await runAsyncBootstrap(
			"sess-1",
			{ postCreateCmd: "npm install", hasBootstrapConfig: true },
			{ sessions, docker, broadcaster },
		);
		await settle();

		expect(spies.markFailed).toHaveBeenCalledWith("sess-1");
		expect(spies.kill).toHaveBeenCalledWith("sess-1");
		expect(order).toEqual(["markFailed", "kill"]);
		expect(spies.runPostCreate).not.toHaveBeenCalled();
		expect(final).toEqual([{ type: "fail", exitCode: 128, stage: "clone" }]);
	});

	it("throw path: runCloneRepo throws → flip + kill + broadcast fail with error", async () => {
		const { sessions, docker, broadcaster, final, spies } = makeFakes();
		sessionConfigStubs.getSessionConfig.mockResolvedValueOnce({
			sessionId: "sess-1",
			repo: { url: "https://example.com/r", auth: "none" },
			bootstrappedAt: null,
		} as never);
		cloneStubs.runCloneRepo.mockRejectedValueOnce(new Error("git not found"));

		await runAsyncBootstrap(
			"sess-1",
			{ postCreateCmd: "npm install", hasBootstrapConfig: true },
			{ sessions, docker, broadcaster },
		);
		await settle();

		expect(spies.markFailed).toHaveBeenCalledWith("sess-1");
		expect(spies.kill).toHaveBeenCalledWith("sess-1");
		expect(spies.runPostCreate).not.toHaveBeenCalled();
		expect(final).toHaveLength(1);
		expect(final[0]).toMatchObject({ type: "fail", exitCode: -1 });
	});

	// Repo-only sessions (clone configured, no postCreate) — bootstrap
	// runs the clone, marks bootstrapped, broadcasts done.
	it("repo-only path: no postCreateCmd → clone runs, gate marked, postStart fires, broadcast done", async () => {
		const { sessions, docker, broadcaster, final, spies } = makeFakes();
		sessionConfigStubs.getSessionConfig.mockResolvedValueOnce({
			sessionId: "sess-1",
			repo: { url: "https://example.com/r", auth: "none" },
			bootstrappedAt: null,
		} as never);
		dbStubs.dbQuery.mockResolvedValueOnce({
			results: [],
			success: true,
			meta: { changes: 1, duration: 0, last_row_id: 0 },
		});

		await runAsyncBootstrap(
			"sess-1",
			{ postStartCmd: "npm run dev", hasBootstrapConfig: true },
			{ sessions, docker, broadcaster },
		);
		await settle();

		expect(cloneStubs.runCloneRepo).toHaveBeenCalled();
		expect(spies.runPostCreate).not.toHaveBeenCalled();
		expect(spies.runPostStart).toHaveBeenCalledWith("sess-1", "npm run dev");
		expect(final).toEqual([{ type: "done", success: true }]);
	});

	// ── #191 PR 191b — full stage pipeline + 10-min cap ────────────────────

	// Issue spec order: gitIdentity → repo → dotfiles → agentSeed →
	// writeEnvFile → postCreate. A swap would break documented contracts:
	// dotfiles install scripts may need git config to commit; the .env
	// file must land AFTER clone (git refuses to populate a non-empty
	// target dir) but BEFORE postCreate (so hooks can source it).
	it("runs stages in declared order (gitIdentity → clone → dotfiles → agentSeed → writeEnvFile → postCreate)", async () => {
		const { sessions, docker, broadcaster, spies } = makeFakes();
		const order: string[] = [];
		sessionConfigStubs.getSessionConfig.mockResolvedValueOnce({
			sessionId: "sess-1",
			repo: { url: "https://example.com/r", auth: "none" },
			gitIdentity: { name: "X", email: "x@y.com" },
			dotfiles: { url: "https://example.com/d.git" },
			agentSeed: { claudeMd: "# x" },
			writeEnvFile: true,
			envVars: [{ type: "plain", name: "FOO", value: "bar" }],
			bootstrappedAt: null,
		} as never);
		gitIdentityStubs.runGitIdentity.mockImplementation(async () => {
			order.push("gitIdentity");
			return { exitCode: 0 };
		});
		cloneStubs.runCloneRepo.mockImplementation(async () => {
			order.push("clone");
			return { exitCode: 0 };
		});
		dotfilesStubs.runDotfiles.mockImplementation(async () => {
			order.push("dotfiles");
			return { exitCode: 0 };
		});
		agentSeedStubs.runAgentSeed.mockImplementation(async () => {
			order.push("agentSeed");
			return { exitCode: 0 };
		});
		writeEnvFileStubs.runWriteEnvFile.mockImplementation(async () => {
			order.push("writeEnvFile");
			return { exitCode: 0 };
		});
		spies.runPostCreate.mockImplementation(async () => {
			order.push("postCreate");
			return { exitCode: 0 };
		});

		await runAsyncBootstrap(
			"sess-1",
			{ postCreateCmd: "npm install", hasBootstrapConfig: true },
			{ sessions, docker, broadcaster },
		);
		await settle();

		expect(order).toEqual([
			"gitIdentity",
			"clone",
			"dotfiles",
			"agentSeed",
			"writeEnvFile",
			"postCreate",
		]);
	});

	// #277 — writeEnvFile stage wiring. The stage is invoked on every
	// config-driven bootstrap (no top-level config gate), so the
	// per-stage no-op decision lives inside runWriteEnvFile based on
	// `enabled`. The runner's job is to forward the toggle + decrypted
	// envVars correctly; the unit tests in writeEnvFile.test.ts pin
	// what the stage does with those args.
	it("invokes writeEnvFile with enabled=true and decrypted envVars when toggle on", async () => {
		const { sessions, docker, broadcaster } = makeFakes();
		sessionConfigStubs.getSessionConfig.mockResolvedValueOnce({
			sessionId: "sess-1",
			writeEnvFile: true,
			// `plain` entries skip decryptSecret (no key material needed
			// in the test env); decryptStoredEntries still runs and
			// produces the `{ FOO: "bar", BAZ: "qux" }` shape the stage
			// expects.
			envVars: [
				{ type: "plain", name: "FOO", value: "bar" },
				{ type: "plain", name: "BAZ", value: "qux" },
			],
			bootstrappedAt: null,
		} as never);

		await runAsyncBootstrap(
			"sess-1",
			{ hasBootstrapConfig: true },
			{ sessions, docker, broadcaster },
		);
		await settle();

		expect(writeEnvFileStubs.runWriteEnvFile).toHaveBeenCalledTimes(1);
		const args = writeEnvFileStubs.runWriteEnvFile.mock.calls[0]![0] as {
			sessionId: string;
			enabled: boolean | undefined;
			envVars: Record<string, string> | undefined;
		};
		expect(args.sessionId).toBe("sess-1");
		expect(args.enabled).toBe(true);
		expect(args.envVars).toEqual({ FOO: "bar", BAZ: "qux" });
	});

	// #277 — toggle-off shape: the stage IS invoked (the runner doesn't
	// gate at this layer), but with `enabled: undefined` so the stage's
	// own early-return kicks in. envVars is also undefined when the
	// config has no entries — preserves the no-clobber invariant when a
	// future caller sets writeEnvFile=true with an empty envVars array.
	it("forwards enabled=undefined and envVars=undefined when toggle omitted and no envVars", async () => {
		const { sessions, docker, broadcaster } = makeFakes();
		sessionConfigStubs.getSessionConfig.mockResolvedValueOnce({
			sessionId: "sess-1",
			gitIdentity: { name: "X", email: "x@y.com" },
			bootstrappedAt: null,
		} as never);

		await runAsyncBootstrap(
			"sess-1",
			{ hasBootstrapConfig: true },
			{ sessions, docker, broadcaster },
		);
		await settle();

		expect(writeEnvFileStubs.runWriteEnvFile).toHaveBeenCalledTimes(1);
		const args = writeEnvFileStubs.runWriteEnvFile.mock.calls[0]![0] as {
			enabled: boolean | undefined;
			envVars: Record<string, string> | undefined;
		};
		expect(args.enabled).toBeUndefined();
		expect(args.envVars).toBeUndefined();
	});

	// #277 — PR #278 review SHOULD-FIX regression guard. When the toggle
	// is off, the runner must NOT call `decryptStoredEntries` even
	// when secret envVars exist on the row. Without the gate, plaintext
	// would live on the heap for the lifetime of the bootstrap pass
	// (then get discarded by writeEnvFile's own early-return), which
	// defeats the "plaintext in scope only at the single boundary"
	// invariant the PR was written to uphold.
	it("does NOT decrypt envVars when writeEnvFile toggle is off", async () => {
		const { sessions, docker, broadcaster } = makeFakes();
		sessionConfigStubs.getSessionConfig.mockResolvedValueOnce({
			sessionId: "sess-1",
			// Toggle omitted — secret entries should NOT be decrypted.
			envVars: [
				{ type: "plain", name: "PLAIN", value: "p" },
				// Shape doesn't matter; the test asserts the mock is
				// never called, so the ciphertext fields are never read.
				{ type: "secret", name: "API_KEY", ciphertext: "c", iv: "i", tag: "t" },
			],
			bootstrappedAt: null,
		} as never);

		await runAsyncBootstrap(
			"sess-1",
			{ hasBootstrapConfig: true },
			{ sessions, docker, broadcaster },
		);
		await settle();

		expect(sessionConfigStubs.decryptStoredEntries).not.toHaveBeenCalled();
		// writeEnvFile is still invoked (the per-stage no-op decision
		// lives inside it), but with envVars=undefined.
		expect(writeEnvFileStubs.runWriteEnvFile).toHaveBeenCalledTimes(1);
		const args = writeEnvFileStubs.runWriteEnvFile.mock.calls[0]![0] as {
			envVars: Record<string, string> | undefined;
		};
		expect(args.envVars).toBeUndefined();
	});

	// #277 — counterpart to the gating test: when the toggle IS on,
	// decryptStoredEntries MUST run exactly once so the rendered file
	// has the right plaintext. Pins both halves of the gate so a future
	// edit that flips the condition's polarity trips one of them.
	it("decrypts envVars exactly once when writeEnvFile toggle is on", async () => {
		const { sessions, docker, broadcaster } = makeFakes();
		sessionConfigStubs.getSessionConfig.mockResolvedValueOnce({
			sessionId: "sess-1",
			writeEnvFile: true,
			envVars: [{ type: "plain", name: "FOO", value: "bar" }],
			bootstrappedAt: null,
		} as never);

		await runAsyncBootstrap(
			"sess-1",
			{ hasBootstrapConfig: true },
			{ sessions, docker, broadcaster },
		);
		await settle();

		expect(sessionConfigStubs.decryptStoredEntries).toHaveBeenCalledTimes(1);
	});

	// #277 — PR #278 round 2 SHOULD-FIX regression guard. The decrypt
	// call MUST live inside runStage's lambda so an AES-GCM
	// tag-mismatch throw lands in runStage's try/catch and triggers
	// `failSession` (status flip + container kill). If the decrypt
	// is hoisted out to a `const` above the runStage call, the throw
	// escapes runAsyncBootstrap entirely; the outer .catch() in
	// routes.ts only broadcasts `fail` and leaves the row at
	// status=running with the container alive — a zombie session.
	it("decrypt throw inside writeEnvFile stage triggers failSession (no zombie)", async () => {
		const { sessions, docker, broadcaster, final, spies } = makeFakes();
		sessionConfigStubs.getSessionConfig.mockResolvedValueOnce({
			sessionId: "sess-1",
			writeEnvFile: true,
			envVars: [{ type: "secret", name: "API_KEY", ciphertext: "c", iv: "i", tag: "t" }],
			bootstrappedAt: null,
		} as never);
		sessionConfigStubs.decryptStoredEntries.mockImplementationOnce(() => {
			throw new Error("decryptSecret: tag mismatch (key rotation?)");
		});

		await runAsyncBootstrap(
			"sess-1",
			{ postCreateCmd: "npm install", hasBootstrapConfig: true },
			{ sessions, docker, broadcaster },
		);
		await settle();

		// Status flipped to failed + container killed — these are the
		// `failSession` calls; without them, the session is a zombie.
		expect(spies.markFailed).toHaveBeenCalledWith("sess-1");
		expect(spies.kill).toHaveBeenCalledWith("sess-1");
		// postCreate never runs because the pipeline short-circuits.
		expect(spies.runPostCreate).not.toHaveBeenCalled();
		// `fail` broadcast carries the stage label so the UI renders
		// the right "Bootstrap stage 'writeEnvFile' failed" message,
		// not a generic "bootstrap" fallback.
		expect(final).toEqual([expect.objectContaining({ type: "fail", stage: "writeEnvFile" })]);
	});

	// #198 — port-readiness probe wiring. The stage runs AFTER postStart
	// (the daemon that answers the probe is usually what postStart
	// launches) and BEFORE broadcaster.finish (broadcast-after-terminal
	// is dropped, so the probe lines would never reach the modal).
	it("runs port-readiness probes with the container name when a port has readiness", async () => {
		const { sessions, docker, broadcaster, final, spies } = makeFakes();
		sessionConfigStubs.getSessionConfig.mockResolvedValueOnce({
			sessionId: "sess-1",
			ports: [
				{ container: 3000, public: false, readiness: { path: "/health", timeoutSec: 30 } },
				{ container: 8080, public: true },
			],
			bootstrappedAt: null,
		} as never);
		const order: string[] = [];
		spies.runPostStart.mockImplementation(async () => {
			order.push("postStart");
		});
		portReadinessStubs.runPortReadinessProbes.mockImplementation(async () => {
			order.push("probes");
		});

		await runAsyncBootstrap(
			"sess-1",
			{ postStartCmd: "npm run dev", hasBootstrapConfig: true },
			{ sessions, docker, broadcaster },
		);
		await settle();

		expect(portReadinessStubs.runPortReadinessProbes).toHaveBeenCalledTimes(1);
		const args = portReadinessStubs.runPortReadinessProbes.mock.calls[0]![0] as {
			containerName: string;
			ports: unknown[];
		};
		expect(args.containerName).toBe("st-sess1");
		expect(args.ports).toHaveLength(2);
		expect(order).toEqual(["postStart", "probes"]);
		expect(final).toEqual([{ type: "done", success: true }]);
	});

	it("skips the probe stage entirely when no port carries readiness", async () => {
		const { sessions, docker, broadcaster, final } = makeFakes();
		sessionConfigStubs.getSessionConfig.mockResolvedValueOnce({
			sessionId: "sess-1",
			gitIdentity: { name: "X", email: "x@y.com" },
			ports: [{ container: 8080, public: true }],
			bootstrappedAt: null,
		} as never);

		await runAsyncBootstrap(
			"sess-1",
			{ hasBootstrapConfig: true },
			{ sessions, docker, broadcaster },
		);
		await settle();

		expect(portReadinessStubs.runPortReadinessProbes).not.toHaveBeenCalled();
		expect(final).toEqual([{ type: "done", success: true }]);
	});

	// Advisory contract: a throwing probe stage (getOrThrow race with a
	// concurrent delete, a runner bug) is logged and swallowed — the
	// session still lands at done/success, never failed.
	it("a throwing probe stage does not fail the session", async () => {
		const { sessions, docker, broadcaster, final, spies } = makeFakes();
		sessionConfigStubs.getSessionConfig.mockResolvedValueOnce({
			sessionId: "sess-1",
			ports: [{ container: 3000, public: false, readiness: { path: "/", timeoutSec: 5 } }],
			bootstrappedAt: null,
		} as never);
		portReadinessStubs.runPortReadinessProbes.mockRejectedValueOnce(new Error("boom"));

		await runAsyncBootstrap(
			"sess-1",
			{ hasBootstrapConfig: true },
			{ sessions, docker, broadcaster },
		);
		await settle();

		expect(spies.markFailed).not.toHaveBeenCalled();
		expect(spies.kill).not.toHaveBeenCalled();
		expect(final).toEqual([{ type: "done", success: true }]);
	});

	// #277 — failure-shape parity with the other stages: a non-zero exit
	// from writeEnvFile flips status, kills the container, broadcasts
	// `fail` with `stage: "writeEnvFile"`, and skips postCreate. Mirrors
	// the dotfiles failure test above — pins the same runStage code path
	// for the new stage so a future edit that special-cases writeEnvFile
	// teardown trips this assertion.
	it("writeEnvFile non-zero exit flips status, kills, broadcasts fail (postCreate skipped)", async () => {
		const { sessions, docker, broadcaster, final, spies } = makeFakes();
		sessionConfigStubs.getSessionConfig.mockResolvedValueOnce({
			sessionId: "sess-1",
			writeEnvFile: true,
			envVars: [{ type: "plain", name: "FOO", value: "bar" }],
			bootstrappedAt: null,
		} as never);
		writeEnvFileStubs.runWriteEnvFile.mockImplementationOnce(async () => ({ exitCode: 13 }));

		await runAsyncBootstrap(
			"sess-1",
			{ postCreateCmd: "npm install", hasBootstrapConfig: true },
			{ sessions, docker, broadcaster },
		);
		await settle();

		expect(spies.markFailed).toHaveBeenCalledWith("sess-1");
		expect(spies.kill).toHaveBeenCalledWith("sess-1");
		expect(spies.runPostCreate).not.toHaveBeenCalled();
		expect(final).toEqual([{ type: "fail", exitCode: 13, stage: "writeEnvFile" }]);
	});

	// Each stage's non-zero exit must hard-fail via the same status-
	// flip-before-kill teardown postCreate already used. Pin one stage
	// (dotfiles) as the canonical example; the same code path serves
	// all stages via the runStage helper.
	it("dotfiles non-zero exit flips status, kills, broadcasts fail (later stages skipped)", async () => {
		const { sessions, docker, broadcaster, final, spies } = makeFakes();
		sessionConfigStubs.getSessionConfig.mockResolvedValueOnce({
			sessionId: "sess-1",
			dotfiles: { url: "https://example.com/d.git" },
			bootstrappedAt: null,
		} as never);
		dotfilesStubs.runDotfiles.mockImplementationOnce(async () => ({ exitCode: 7 }));

		await runAsyncBootstrap(
			"sess-1",
			{ postCreateCmd: "npm install", hasBootstrapConfig: true },
			{ sessions, docker, broadcaster },
		);
		await settle();

		expect(spies.markFailed).toHaveBeenCalledWith("sess-1");
		expect(spies.kill).toHaveBeenCalledWith("sess-1");
		expect(agentSeedStubs.runAgentSeed).not.toHaveBeenCalled();
		expect(spies.runPostCreate).not.toHaveBeenCalled();
		expect(final).toEqual([{ type: "fail", exitCode: 7, stage: "dotfiles" }]);
	});

	// PR #218 round 1 NIT: a stage that throws SYNCHRONOUSLY (before
	// any await) AFTER the timer has fired must surface its OWN error
	// message, not "bootstrap timeout". The discriminator now requires
	// the error itself to be AbortError/TimeoutError — `signal.aborted`
	// alone is not enough, since it stays true after the timer fires
	// regardless of what later throws.
	it("preserves stage-specific error message when timer fires before a sync throw", async () => {
		vi.useFakeTimers();
		try {
			const { sessions, docker, broadcaster, final } = makeFakes();
			sessionConfigStubs.getSessionConfig.mockResolvedValueOnce({
				sessionId: "sess-1",
				dotfiles: { url: "git@example.com:o/p.git" },
				bootstrappedAt: null,
			} as never);

			// cloneRepo blocks on a manual resolver so the test can
			// advance time externally between clone and dotfiles.
			let cloneFinish: () => void = () => {};
			cloneStubs.runCloneRepo.mockImplementationOnce(
				() =>
					new Promise<{ exitCode: number }>((resolve) => {
						cloneFinish = () => resolve({ exitCode: 0 });
					}),
			);
			// dotfiles throws SYNCHRONOUSLY (before any await) with a
			// stage-specific error.
			dotfilesStubs.runDotfiles.mockImplementationOnce(async () => {
				throw new Error("dotfiles: SSH credential missing");
			});

			const runPromise = runAsyncBootstrap(
				"sess-1",
				{ postCreateCmd: "npm install", hasBootstrapConfig: true },
				{ sessions, docker, broadcaster },
			);
			// Let the runner enter cloneRepo (which is now blocked on
			// our manual resolver).
			await Promise.resolve();
			await Promise.resolve();
			// Advance past the cap — timer fires, abortController
			// aborts, signal.aborted flips true.
			await vi.advanceTimersByTimeAsync(10 * 60 * 1000 + 100);
			// Now release cloneRepo. Runner proceeds to dotfiles, which
			// throws sync. The catch handler sees signal.aborted=true
			// but the error name is "Error", NOT AbortError/TimeoutError.
			cloneFinish();
			await runPromise;

			const failMsg = final.find((m) => m.type === "fail");
			expect(failMsg).toMatchObject({ type: "fail", exitCode: -1 });
			expect((failMsg as { error: string }).error).toBe("dotfiles: SSH credential missing");
			expect((failMsg as { error: string }).error).not.toMatch(/bootstrap timeout/);
		} finally {
			vi.useRealTimers();
		}
	});

	// 10-minute wall-clock cap. A stage that hangs past the cap is
	// aborted (the AbortError surfaces from streamExec via the
	// stream-destroy mechanism), and the runner emits a clear
	// "bootstrap timeout" message before the terminal fail.
	it("aborts the in-flight stage and broadcasts a timeout message when the wall-clock cap fires", async () => {
		vi.useFakeTimers();
		try {
			const { sessions, docker, broadcaster, final, spies } = makeFakes();
			sessionConfigStubs.getSessionConfig.mockResolvedValueOnce({
				sessionId: "sess-1",
				dotfiles: { url: "https://example.com/d.git" },
				bootstrappedAt: null,
			} as never);
			// dotfiles "stage" never resolves on its own — it'll only
			// settle when the abort signal fires its `error` listener.
			// Simulate by listening for abort and rejecting with an
			// AbortError (matching what streamExec does in production).
			dotfilesStubs.runDotfiles.mockImplementationOnce(async (args) => {
				return new Promise((_resolve, reject) => {
					args.signal?.addEventListener("abort", () => {
						reject(new DOMException("aborted", "AbortError"));
					});
				});
			});

			const runPromise = runAsyncBootstrap(
				"sess-1",
				{ postCreateCmd: "npm install", hasBootstrapConfig: true },
				{ sessions, docker, broadcaster },
			);
			// Advance past the 10-min cap — timer fires, abort
			// propagates, dotfiles rejects, runner enters timeout
			// handler.
			await vi.advanceTimersByTimeAsync(10 * 60 * 1000 + 100);
			await runPromise;

			expect(spies.markFailed).toHaveBeenCalledWith("sess-1");
			expect(spies.kill).toHaveBeenCalledWith("sess-1");
			expect(spies.runPostCreate).not.toHaveBeenCalled();
			// Final terminal message is `fail` with the timeout error
			// string surfaced via the broadcaster.
			const failMsg = final.find((m) => m.type === "fail");
			expect(failMsg).toMatchObject({
				type: "fail",
				exitCode: -1,
			});
			expect((failMsg as { error: string }).error).toMatch(/bootstrap timeout/);
			// #274 NIT fix: the timeout message must also land in the
			// persisted log (was bypassing `onOutput` and only going to
			// the WS, so a "View log" modal opened after the timeout
			// would show every other chunk but NOT the most useful
			// line — the cap that fired).
			expect(spies.setBootstrapLog).toHaveBeenCalledTimes(1);
			const [_sid, log] = spies.setBootstrapLog.mock.calls[0]!;
			expect(log).toMatch(/bootstrap timeout/);
		} finally {
			vi.useRealTimers();
		}
	});

	// ── #274 — bootstrap-log persistence ──────────────────────────────────

	it("persists captured output to bootstrap_log on success", async () => {
		const { sessions, docker, broadcaster, spies } = makeFakes();
		spies.runPostCreate.mockImplementation(
			async (_id: string, _cmd: string, onOutput: (s: string) => void) => {
				onOutput("npm install\n");
				onOutput("added 142 packages in 3s\n");
				return { exitCode: 0 };
			},
		);
		dbStubs.dbQuery.mockResolvedValueOnce({
			results: [],
			success: true,
			meta: { changes: 1, duration: 0, last_row_id: 0 },
		});

		await runAsyncBootstrap(
			"sess-1",
			{ postCreateCmd: "npm install" },
			{ sessions, docker, broadcaster },
		);
		await settle();

		expect(spies.setBootstrapLog).toHaveBeenCalledTimes(1);
		const [_sid, log] = spies.setBootstrapLog.mock.calls[0]!;
		expect(log).toContain("npm install");
		expect(log).toContain("added 142 packages");
	});

	it("persists captured output to bootstrap_log on failure — and BEFORE failSession runs", async () => {
		// The order matters: a fast subsequent GET /bootstrap-log
		// against a session that just flipped to `failed` must see
		// the populated log, not an empty string.
		const { sessions, docker, broadcaster, spies } = makeFakes();
		spies.runPostCreate.mockImplementation(
			async (_id: string, _cmd: string, onOutput: (s: string) => void) => {
				onOutput("error: missing .env file referenced by postCreate\n");
				return { exitCode: 1 };
			},
		);

		await runAsyncBootstrap(
			"sess-1",
			{ postCreateCmd: "node check-env.js" },
			{ sessions, docker, broadcaster },
		);
		await settle();

		expect(spies.setBootstrapLog).toHaveBeenCalledTimes(1);
		const [_sid, log] = spies.setBootstrapLog.mock.calls[0]!;
		expect(log).toContain("missing .env file");
		// Failure path also flipped status — both writes are present.
		expect(spies.markFailed).toHaveBeenCalledWith("sess-1");
		// Order is the load-bearing invariant: setBootstrapLog MUST
		// land before markFailed so a GET /bootstrap-log
		// racing the flip sees populated content. Vitest's
		// `invocationCallOrder` is monotonically increasing across all
		// mocks in the test run, so a strict `<` comparison pins the
		// relative order. A regression that reversed the awaits (or a
		// future refactor that moved persistLog after failSession)
		// would flip this comparison and fail the test loudly.
		const setLogOrder = spies.setBootstrapLog.mock.invocationCallOrder[0]!;
		const markFailedOrder = spies.markFailed.mock.invocationCallOrder[0]!;
		expect(setLogOrder).toBeLessThan(markFailedOrder);
	});

	it("survives a database hiccup on setBootstrapLog without crashing the runner (best-effort persistence)", async () => {
		// Bootstrap output persistence is debug-only — if the database fails to
		// write the column we must NOT block the terminal broadcast.
		// Without this guard a transient database error would leave the
		// modal hung waiting for done/fail forever.
		const { sessions, docker, broadcaster, final, spies } = makeFakes();
		spies.setBootstrapLog.mockRejectedValue(new Error("database down"));
		spies.runPostCreate.mockImplementation(
			async (_id: string, _cmd: string, onOutput: (s: string) => void) => {
				onOutput("ok\n");
				return { exitCode: 0 };
			},
		);
		dbStubs.dbQuery.mockResolvedValueOnce({
			results: [],
			success: true,
			meta: { changes: 1, duration: 0, last_row_id: 0 },
		});

		await runAsyncBootstrap(
			"sess-1",
			{ postCreateCmd: "echo ok" },
			{ sessions, docker, broadcaster },
		);
		await settle();

		// Critical: terminal `done` broadcast fired despite the persist
		// failure. The user's modal closes normally; only the post-
		// failure debug surface (bootstrap-log endpoint) is degraded.
		expect(final).toEqual([{ type: "done", success: true }]);
	});

	it("tail-truncates output past BOOTSTRAP_LOG_MAX_BYTES — keeps the END (failure messages live there)", async () => {
		const { BOOTSTRAP_LOG_MAX_BYTES } = await import("./bootstrap.js");
		const { sessions, docker, broadcaster, spies } = makeFakes();
		// Emit one chunk of "noise" (early progress lines we expect
		// to drop) then a chunk with the failure marker at the tail.
		const noise = "x".repeat(BOOTSTRAP_LOG_MAX_BYTES);
		const tail = "FATAL: this is the line the user actually needs\n";
		spies.runPostCreate.mockImplementation(
			async (_id: string, _cmd: string, onOutput: (s: string) => void) => {
				onOutput(noise);
				onOutput(tail);
				return { exitCode: 1 };
			},
		);

		await runAsyncBootstrap(
			"sess-1",
			{ postCreateCmd: "false" },
			{ sessions, docker, broadcaster },
		);
		await settle();

		const [_sid, log] = spies.setBootstrapLog.mock.calls[0]!;
		// CRITICAL: the failure tail survived even though the total
		// bytes emitted exceeded the cap. A head-trim that lost the
		// tail would defeat the entire purpose of the feature.
		expect(log).toContain("FATAL");
		// The cap held — total length is at most cap + length of one
		// final chunk (the front-trim drops whole chunks, so the
		// stored size can briefly exceed the cap by up to one chunk's
		// worth, but never by an order of magnitude).
		expect((log as string).length).toBeLessThanOrEqual(BOOTSTRAP_LOG_MAX_BYTES + tail.length);
	});
});

// ── drainInFlightBootstraps (#348) ─────────────────────────────────────────
// A SIGTERM mid-bootstrap must leave the session in the terminal `failed`
// state via the same finishWithFail machinery the 10-min cap uses — not
// stranded half-provisioned at status='running'. The drain aborts every
// registered run and awaits its teardown (status flip + log persist + kill).
describe("drainInFlightBootstraps (#348)", () => {
	function makeFakes() {
		const markFailed = vi.fn(async () => true);
		const kill = vi.fn(async () => undefined);
		const runPostCreate = vi.fn();
		const runPostStart = vi.fn(async () => undefined);
		const setBootstrapLog = vi.fn(async () => undefined);
		// #198 — the readiness stage resolves the container name via
		// getOrThrow; a fixed fake keeps every test deterministic.
		const getOrThrow = vi.fn(async () => ({ containerName: "st-sess1" }));
		const sessions = { markFailed, setBootstrapLog, getOrThrow } as unknown as SessionManager;
		const docker = { kill, runPostCreate, runPostStart } as unknown as DockerManager;
		const broadcaster = new BootstrapBroadcaster();
		const final: BootstrapMessage[] = [];
		broadcaster.subscribe("sess-1", (m) => {
			if (m.type === "done" || m.type === "fail") final.push(m);
		});
		return { sessions, docker, broadcaster, final, markFailed, kill, setBootstrapLog };
	}
	const settle = () => new Promise<void>((r) => setImmediate(r));

	it("resolves immediately when nothing is in flight", async () => {
		await expect(drainInFlightBootstraps()).resolves.toBeUndefined();
	});

	it("aborts a hung stage: status→failed, kill, shutdown reason in broadcast AND persisted log", async () => {
		const { sessions, docker, broadcaster, final, markFailed, kill, setBootstrapLog } = makeFakes();
		// Stage that hangs until the run's signal aborts — the shape of a
		// long `npm install` interrupted by a deploy.
		(docker.runPostCreate as ReturnType<typeof vi.fn>).mockImplementation(
			(_id: string, _cmd: string, _out: (s: string) => void, signal: AbortSignal) =>
				new Promise((_resolve, reject) => {
					signal.addEventListener("abort", () => reject(signal.reason), { once: true });
				}),
		);

		const run = runAsyncBootstrap(
			"sess-1",
			{ postCreateCmd: "npm install" },
			{ sessions, docker, broadcaster },
		);
		await settle(); // let the pipeline reach the hung stage

		await drainInFlightBootstraps();
		await run;

		expect(markFailed).toHaveBeenCalledWith("sess-1");
		expect(kill).toHaveBeenCalledWith("sess-1");
		// The abort must be reported as a SHUTDOWN, not misattributed to
		// the 10-min cap ("bootstrap timeout") — the discriminator keys
		// on signal.reason.name.
		expect(final).toEqual([
			expect.objectContaining({
				type: "fail",
				stage: "postCreate",
				error: expect.stringContaining("backend shut down"),
			}),
		]);
		const [, log] = setBootstrapLog.mock.calls[0]!;
		expect(log).toContain("backend shut down");
	});

	it("is a no-op for runs that already completed (registry cleaned up)", async () => {
		const { sessions, docker, broadcaster, markFailed } = makeFakes();
		(docker.runPostCreate as ReturnType<typeof vi.fn>).mockImplementation(async () => ({
			exitCode: 0,
		}));
		dbStubs.dbQuery.mockResolvedValueOnce({
			results: [],
			success: true,
			meta: { changes: 1, duration: 0, last_row_id: 0 },
		});
		await runAsyncBootstrap("sess-1", { postCreateCmd: "true" }, { sessions, docker, broadcaster });
		await drainInFlightBootstraps();
		// No late abort machinery fired against the finished run.
		expect(markFailed).not.toHaveBeenCalled();
	});
});

// ── waitForRuntimeReady (#393) ──────────────────────────────────────────────

describe("waitForRuntimeReady (#393)", () => {
	const makeDockerStub = (impl: () => Promise<boolean>) =>
		({ isRuntimeReady: vi.fn(impl) }) as unknown as DockerManager;

	afterEach(() => {
		vi.useRealTimers();
	});

	it("returns silently when the first probe is already ready", async () => {
		const docker = makeDockerStub(async () => true);
		const onOutput = vi.fn();
		await waitForRuntimeReady("s1", docker, onOutput, new AbortController().signal);
		// The common case (respawn onto a warm image) must not spam the
		// bootstrap log with a waiting/ready pair for a 0-ms wait.
		expect(onOutput).not.toHaveBeenCalled();
	});

	it("polls until the sentinel appears, announcing the wait once", async () => {
		vi.useFakeTimers();
		let probes = 0;
		const docker = makeDockerStub(async () => ++probes >= 3);
		const onOutput = vi.fn();
		const wait = waitForRuntimeReady("s1", docker, onOutput, new AbortController().signal);
		await vi.advanceTimersByTimeAsync(RUNTIME_READY_POLL_INTERVAL_MS * 3);
		await wait;
		expect(probes).toBe(3);
		expect(onOutput).toHaveBeenCalledTimes(2);
		expect(onOutput.mock.calls[0]?.[0]).toContain("waiting for container runtime");
		expect(onOutput.mock.calls[1]?.[0]).toContain("runtime ready after");
	});

	it("proceeds with a WARN after the cap (pre-sentinel image)", async () => {
		vi.useFakeTimers();
		const docker = makeDockerStub(async () => false);
		const onOutput = vi.fn();
		const wait = waitForRuntimeReady("s1", docker, onOutput, new AbortController().signal);
		await vi.advanceTimersByTimeAsync(RUNTIME_READY_WAIT_CAP_MS + RUNTIME_READY_POLL_INTERVAL_MS);
		await wait;
		expect(onOutput).toHaveBeenLastCalledWith(expect.stringContaining("WARN"));
	});

	it("proceeds (never throws) when the probe errors — container torn down mid-wait", async () => {
		const docker = makeDockerStub(async () => {
			throw new Error("no such container");
		});
		const onOutput = vi.fn();
		await expect(
			waitForRuntimeReady("s1", docker, onOutput, new AbortController().signal),
		).resolves.toBeUndefined();
	});

	it("returns without probing when the signal is already aborted", async () => {
		const ac = new AbortController();
		ac.abort();
		const docker = makeDockerStub(async () => true);
		const onOutput = vi.fn();
		await waitForRuntimeReady("s1", docker, onOutput, ac.signal);
		expect(docker.isRuntimeReady).not.toHaveBeenCalled();
	});
});
