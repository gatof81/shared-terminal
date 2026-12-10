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
vi.mock("../db.js", () => ({
	dbQuery: vi.fn(async (sql: string) =>
		sql.includes("SELECT DISTINCT slot")
			? { results: runningSlots.map((slot) => ({ slot })) }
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

	// #374: every runner restarts itself (adapter and all) when its file's mtime
	// changes; a boot of the same build must not touch it.
	it("writes nothing when the package is the same; any change of it, a skill's too, rewrites the runner", async () => {
		const fs = await import("node:fs");
		const os = await import("node:os");
		const path = await import("node:path");
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-runtime-"));
		try {
			const src = path.join(dir, "src");
			fs.cpSync(path.resolve(__dirname, "../../../acp-runtime"), src, { recursive: true });
			const acp = new AcpAgents(
				{ ...acpConfigFromEnv("/ws", 3001), runtimeDir: dir, runnerSrc: src, testRuntime: false },
				{} as never,
			);
			const runner = path.join(dir, "st", "runner.mjs");
			const stamp = () => {
				const st = fs.statSync(runner);
				return `${st.ino} ${st.mtimeMs}`;
			};
			await acp.installRunnerFiles();
			const first = stamp();
			await acp.installRunnerFiles();
			expect(stamp()).toBe(first);
			// A skill changed, nothing else: the runner is rewritten (it installs skills at start).
			fs.appendFileSync(path.join(src, "skills", "coordinar", "SKILL.md"), "\nmás\n");
			await acp.installRunnerFiles();
			const second = stamp();
			expect(second).not.toBe(first);
			expect(
				fs.readFileSync(path.join(dir, "st", "skills", "coordinar", "SKILL.md"), "utf8"),
			).toMatch(/más\n$/);
			// A skill added, or `st` changed: the same.
			fs.mkdirSync(path.join(src, "skills", "nueva"));
			fs.writeFileSync(path.join(src, "skills", "nueva", "SKILL.md"), "x\n");
			await acp.installRunnerFiles();
			const third = stamp();
			expect(third).not.toBe(second);
			fs.appendFileSync(path.join(src, "bin", "st"), "\n");
			await acp.installRunnerFiles();
			expect(stamp()).not.toBe(third);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});
