// The runner watchdog: it acts on the runner loop's real liveness, never on
// silence, launches only what is proven dead, and never twice at once.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
	holdUntilBootstrapped,
	onBootstrapReleased,
	releaseBootstrapHold,
} from "../bootstrapHold.js";

const row = {
	agent_id: "11111111-2222-3333-4444-555555555555",
	session_id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
	owner_user_id: "u1",
	name: "developer",
	runtime: "claude-acp-0.108.0",
	model: "claude-sonnet-5-5",
	created_at: "2026-11-17 00:00:00",
	max_concurrency: 1,
};
/** Slots with a message `running` past the cap (the launch's read of them). */
const runningSlots: number[] = [];
/** The slots a pending key is pinned to that run nothing (AcpAgents.affineIdleSlots). */
let affine: number[] = [];
vi.mock("../db.js", () => ({
	dbQuery: vi.fn(async (sql: string) =>
		sql.includes("SELECT DISTINCT slot")
			? { results: runningSlots.map((slot) => ({ slot })) }
			: sql.includes("aff AS")
				? { results: affine.map((slot) => ({ slot })) }
				: { results: [row] },
	),
}));

type Probe = { exitCode: number | null } | Error;

function fakeDocker(opts: { running: string | null; probe: Probe | (() => Promise<Probe>) }) {
	const calls = { probes: 0, launches: [] as string[][] };
	return {
		calls,
		docker: {
			runningContainerId: vi.fn(async () => opts.running),
			execCapture: vi.fn(async () => {
				calls.probes++;
				const p = typeof opts.probe === "function" ? await opts.probe() : opts.probe;
				if (p instanceof Error) throw p;
				return {
					stdout: Buffer.alloc(0),
					stderr: Buffer.alloc(0),
					exitCode: p.exitCode,
					truncated: false,
					timedOut: false,
				};
			}),
			execDetached: vi.fn(async (_id: string, cmd: string[]) => {
				calls.launches.push(cmd);
			}),
		},
	};
}

const acp_onStarted = (acp: InstanceType<typeof AcpAgents>) =>
	acp.hooks().onStarted(row.session_id, "c1");
let AcpAgents: typeof import("./agents.js").AcpAgents;
let acpConfigFromEnv: typeof import("./agents.js").acpConfigFromEnv;
beforeAll(async () => {
	process.env.SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
	({ AcpAgents, acpConfigFromEnv } = await import("./agents.js"));
});

async function make(opts: Parameters<typeof fakeDocker>[0]) {
	const f = fakeDocker(opts);
	const acp = new AcpAgents(acpConfigFromEnv("/ws", 3001), f.docker as any);
	await acp.bySession(row.session_id); // the agent is known (as after boot/create)
	return { acp, calls: f.calls };
}

describe("ACP runner watchdog", () => {
	beforeEach(() => vi.clearAllMocks());

	it("a live loop is left alone, however silent the runner is", async () => {
		const { acp, calls } = await make({ running: "c1", probe: { exitCode: 0 } });
		await acp.watchdogTick();
		expect(calls.probes).toBe(1);
		expect(calls.launches).toHaveLength(0);
	});

	it("a loop proven dead is launched again, under the launch lock", async () => {
		const { acp, calls } = await make({ running: "c1", probe: { exitCode: 1 } });
		await acp.watchdogTick();
		expect(calls.launches).toHaveLength(1);
		expect(calls.launches[0].slice(0, 3)).toEqual(["flock", "-n", "/tmp/st-acp-runner.lock"]);
		expect(calls.launches[0].at(-1)).toBe("st-acp-runner-loop");
	});

	it("a runner alive without its loop is not doubled", async () => {
		const { acp, calls } = await make({ running: "c1", probe: { exitCode: 3 } });
		await acp.watchdogTick();
		await acp.watchdogTick();
		expect(calls.launches).toHaveLength(0);
	});

	it("an unanswered probe (error, timeout) launches nothing", async () => {
		for (const probe of [new Error("exec failed"), { exitCode: null }, { exitCode: 126 }]) {
			const { acp, calls } = await make({ running: "c1", probe });
			await acp.watchdogTick();
			expect(calls.launches).toHaveLength(0);
		}
	});

	it("a container that is not running is not probed", async () => {
		const { acp, calls } = await make({ running: null, probe: { exitCode: 1 } });
		await acp.watchdogTick();
		expect(calls.probes).toBe(0);
		expect(calls.launches).toHaveLength(0);
	});

	it("overlapping ticks check an agent once (single-flight)", async () => {
		let release!: () => void;
		const gate = new Promise<void>((ok) => {
			release = ok;
		});
		const { acp, calls } = await make({
			running: "c1",
			probe: async () => {
				await gate;
				return { exitCode: 1 };
			},
		});
		const a = acp.watchdogTick();
		const b = acp.watchdogTick();
		release();
		await Promise.all([a, b]);
		expect(calls.probes).toBe(1);
		expect(calls.launches).toHaveLength(1);
	});
});

describe("ACP runner watchdog with slots", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		row.max_concurrency = 1;
	});

	it("each slot is probed on its own; only the dead one is launched, with its own lock, log and argument", async () => {
		row.max_concurrency = 2;
		const probes = [{ exitCode: 0 }, { exitCode: 1 }]; // slot 1 alive (busy or not), slot 2 dead
		const { acp, calls } = await make({
			running: "c1",
			probe: async () => probes.shift() as Probe,
		});
		await acp.watchdogTick();
		expect(calls.probes).toBe(2);
		expect(calls.launches).toHaveLength(1);
		expect(calls.launches[0].slice(0, 3)).toEqual(["flock", "-n", "/tmp/st-acp-runner-2.lock"]);
		expect(calls.launches[0][5]).toBe(
			"while true; do node --no-warnings /opt/st-acp/st/runner.mjs 2 >> /tmp/st-acp-runner-2.log 2>&1; sleep 3; done",
		);
		expect(calls.launches[0].at(-1)).toBe("st-acp-runner-loop-2");
	});

	// E5 #201: a cap lowered while slot 3 ran left its message to slot 3 alone;
	// after a container restart nothing launched slot 3, and the message stayed
	// `running` for ever (its key blocked, one place of the cap taken).
	it("a slot past a lowered cap that still has a message running is launched too, on start and by the watchdog", async () => {
		row.max_concurrency = 2;
		runningSlots.splice(0, Infinity, 3);
		try {
			const lock = (cmd: string[]) => cmd[2];
			const started = await make({ running: "c1", probe: { exitCode: 1 } });
			acp_onStarted(started.acp);
			await vi.waitFor(() => expect(started.calls.launches).toHaveLength(3));
			expect(started.calls.launches.map(lock)).toEqual([
				"/tmp/st-acp-runner.lock",
				"/tmp/st-acp-runner-2.lock",
				"/tmp/st-acp-runner-3.lock",
			]);
			const probes = [{ exitCode: 0 }, { exitCode: 0 }, { exitCode: 1 }];
			const watched = await make({ running: "c1", probe: async () => probes.shift() as Probe });
			await watched.acp.watchdogTick();
			expect(watched.calls.probes).toBe(3);
			expect(watched.calls.launches.map(lock)).toEqual(["/tmp/st-acp-runner-3.lock"]);
			// Nothing running there any more: past the cap, it is not launched again.
			runningSlots.length = 0;
			const idle = await make({ running: "c1", probe: { exitCode: 1 } });
			await idle.acp.watchdogTick();
			expect(idle.calls.launches.map(lock)).toEqual([
				"/tmp/st-acp-runner.lock",
				"/tmp/st-acp-runner-2.lock",
			]);
		} finally {
			runningSlots.length = 0;
		}
	});

	it("a one-slot agent launches exactly the runner of always", async () => {
		const { acp, calls } = await make({ running: "c1", probe: { exitCode: 1 } });
		await acp.watchdogTick();
		expect(calls.launches).toEqual([
			[
				"flock",
				"-n",
				"/tmp/st-acp-runner.lock",
				"sh",
				"-c",
				"while true; do node --no-warnings /opt/st-acp/st/runner.mjs >> /tmp/st-acp-runner.log 2>&1; sleep 3; done",
				"st-acp-runner-loop",
			],
		]);
	});
});

// bootstrapHold.ts: the runner of a session whose creation bootstrap is
// still running is not launched by any path; it starts when the bootstrap
// ends. A session without a hold (no bootstrap, a restart) starts at once.
describe("ACP runner and the creation bootstrap", () => {
	beforeEach(() => vi.clearAllMocks());

	it("no path launches the runner while the bootstrap holds the session", async () => {
		const { acp, calls } = await make({ running: "c1", probe: { exitCode: 1 } });
		holdUntilBootstrapped(row.session_id);
		try {
			acp.hooks().onStarted(row.session_id, "c1");
			expect(await acp.ensureRunner(row.session_id, "c1")).toBe(false);
			await acp.watchdogTick();
			await acp.ensureAllRunning();
			expect(calls.probes).toBe(0);
			expect(calls.launches).toHaveLength(0);
		} finally {
			releaseBootstrapHold(row.session_id, false);
		}
	});

	it("the bootstrap's end launches it (through the probe: never a twin)", async () => {
		const { acp, calls } = await make({ running: "c1", probe: { exitCode: 1 } });
		holdUntilBootstrapped(row.session_id);
		const off = onBootstrapReleased((sid) => void acp.onBootstrapped(sid));
		releaseBootstrapHold(row.session_id, true);
		off();
		await vi.waitFor(() => expect(calls.launches).toHaveLength(1));
		expect(calls.probes).toBe(1);
	});

	it("without a hold (no bootstrap, a container restart) onStarted launches at once", async () => {
		const { acp, calls } = await make({ running: "c1", probe: { exitCode: 1 } });
		acp.hooks().onStarted(row.session_id, "c1");
		await vi.waitFor(() => expect(calls.launches).toHaveLength(1));
	});
});

// #375: a key pinned to a slot whose runner died waited for the tick (~30 s).
describe("ACP runner probed for a queued key pinned to a silent slot", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.restoreAllMocks();
		affine = [1];
	});
	const queued = (acp: InstanceType<typeof AcpAgents>) =>
		acp.emit(row.owner_user_id, {
			type: "message",
			message: {
				id: 7,
				owner_user_id: row.owner_user_id,
				to_id: row.name,
				state: "pending",
			} as never,
		});
	// The probe runs after a read: what it did is known once the agent is no longer being checked.
	const settled = async (
		acp: InstanceType<typeof AcpAgents>,
		calls: { probes: number },
		n: number,
	) =>
		vi.waitFor(() => {
			expect(calls.probes).toBe(n);
			expect((acp as unknown as { checking: Set<string> }).checking.size).toBe(0);
		});

	it("its loop proven dead: relaunched at once, without the watchdog's tick", async () => {
		const { acp, calls } = await make({ running: "c1", probe: { exitCode: 1 } });
		queued(acp);
		await vi.waitFor(() => expect(calls.launches).toHaveLength(1));
		expect(calls.launches[0].slice(0, 3)).toEqual(["flock", "-n", "/tmp/st-acp-runner.lock"]);
	});

	it("its loop alive though it does not claim (a turn of its adapter, a login wait): nothing launched", async () => {
		const { acp, calls } = await make({ running: "c1", probe: { exitCode: 0 } });
		queued(acp);
		await settled(acp, calls, 1);
		expect(calls.launches).toHaveLength(0);
	});

	it("not while that slot has a claim in flight, nor when the key is pinned to no idle slot", async () => {
		const { acp, calls } = await make({ running: "c1", probe: { exitCode: 1 } });
		const done = acp.claimInFlight(row as never, 1);
		queued(acp);
		affine = [];
		queued(acp);
		await new Promise((ok) => setImmediate(ok));
		await settled(acp, calls, 0);
		affine = [1];
		done();
		queued(acp);
		await vi.waitFor(() => expect(calls.launches).toHaveLength(1));
	});

	it("at most one probe per PROBE_TIMEOUT_MS (10 s) however many messages queue", async () => {
		let now = 1_000_000;
		vi.spyOn(Date, "now").mockImplementation(() => now);
		const { acp, calls } = await make({ running: "c1", probe: { exitCode: 0 } });
		queued(acp);
		await settled(acp, calls, 1);
		for (let i = 0; i < 5; i++) queued(acp);
		now += 9_999;
		queued(acp);
		await new Promise((ok) => setImmediate(ok));
		await settled(acp, calls, 1);
		now += 1;
		queued(acp);
		await settled(acp, calls, 2);
	});
});

describe("installRunnerFiles", () => {
	it("copies the shared skills next to the runner, replacing the previous set", async () => {
		const fs = await import("node:fs");
		const os = await import("node:os");
		const path = await import("node:path");
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-runtime-"));
		try {
			const stale = path.join(dir, "st", "skills", "retirada");
			fs.mkdirSync(stale, { recursive: true });
			fs.writeFileSync(path.join(stale, "SKILL.md"), "vieja\n");
			const acp = new AcpAgents(
				{ ...acpConfigFromEnv("/ws", 3001), runtimeDir: dir, testRuntime: false },
				{} as never,
			);
			await acp.installRunnerFiles();
			const src = path.resolve(__dirname, "../../../acp-runtime/skills/coordinar/SKILL.md");
			expect(fs.readFileSync(path.join(dir, "st", "skills", "coordinar", "SKILL.md"), "utf8")).toBe(
				fs.readFileSync(src, "utf8"),
			);
			expect(fs.existsSync(stale)).toBe(false);
			expect(fs.existsSync(path.join(dir, "st", "runner.mjs"))).toBe(true);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	// #374: runners restart when runner.mjs's mtime moves, so a boot with the
	// same package must not touch it; any change in the package must.
	it("rewrites nothing when the package is unchanged, and moves runner.mjs on any change", async () => {
		const fs = await import("node:fs");
		const os = await import("node:os");
		const path = await import("node:path");
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-runtime-"));
		const src = fs.mkdtempSync(path.join(os.tmpdir(), "st-runner-src-"));
		try {
			fs.cpSync(path.resolve(__dirname, "../../../acp-runtime"), src, { recursive: true });
			const acp = new AcpAgents(
				{ ...acpConfigFromEnv("/ws", 3001), runtimeDir: dir, runnerSrc: src, testRuntime: false },
				{} as never,
			);
			const runner = path.join(dir, "st", "runner.mjs");
			const old = new Date("2026-01-01T00:00:00Z");
			const age = () => fs.utimesSync(runner, old, old);
			const mtime = () => fs.statSync(runner).mtimeMs;
			await acp.installRunnerFiles();
			age();
			await acp.installRunnerFiles();
			expect(mtime()).toBe(old.getTime());

			fs.appendFileSync(path.join(src, "skills", "coordinar", "SKILL.md"), "\nnuevo\n");
			await acp.installRunnerFiles();
			expect(mtime()).not.toBe(old.getTime());
			expect(
				fs.readFileSync(path.join(dir, "st", "skills", "coordinar", "SKILL.md"), "utf8"),
			).toMatch(/nuevo/);

			age();
			fs.mkdirSync(path.join(src, "skills", "otra"));
			fs.writeFileSync(path.join(src, "skills", "otra", "SKILL.md"), "x\n");
			await acp.installRunnerFiles();
			expect(mtime()).not.toBe(old.getTime());

			age();
			fs.chmodSync(path.join(dir, "st", "bin", "st"), 0o644);
			await acp.installRunnerFiles();
			expect(mtime()).not.toBe(old.getTime());
			expect(fs.statSync(path.join(dir, "st", "bin", "st")).mode & 0o777).toBe(0o755);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
			fs.rmSync(src, { recursive: true, force: true });
		}
	});
});

describe("acpConfigFromEnv", () => {
	it("a mistyped numeric cap stops the boot instead of turning into no cap (#1482)", () => {
		// `depth > NaN` is always false: ACP_MAX_DEPTH=6x used to remove the loop guard.
		expect(() => acpConfigFromEnv("/ws", 3001, { ACP_MAX_DEPTH: "6x" })).toThrow(
			"ACP_MAX_DEPTH must be an integer ≥ 1",
		);
		expect(() => acpConfigFromEnv("/ws", 3001, { ACP_MAX_RUNNING: "0" })).toThrow(
			"ACP_MAX_RUNNING",
		);
		expect(() => acpConfigFromEnv("/ws", 3001, { ACP_MAX_CONTINUATIONS: "-1" })).toThrow(
			"ACP_MAX_CONTINUATIONS must be an integer ≥ 0",
		);
	});

	it("unset or empty ⇒ the defaults; 0 where it means something", () => {
		const c = acpConfigFromEnv("/ws", 3001, { ACP_MAX_DEPTH: "", ACP_TASK_BUDGET: "0" });
		expect(c.maxDepth).toBe(6);
		expect(c.maxRunning).toBe(6);
		expect(c.taskBudget).toBe(0);
		expect(c.maxContinuations).toBe(20);
	});
});
