import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// dbQuery is the only direct database touch-point in DockerManager (reconcile()).
// Every other path is reached through the fake SessionManager. Default to an
// empty result so tests that don't exercise reconcile aren't affected.
const dbStubs = vi.hoisted(() => ({
	dbQuery: vi.fn(async () => ({ results: [], meta: { changes: 0 } })),
}));
vi.mock("./db.js", () => dbStubs);

import { demuxDockerOutputAll } from "./dockerFrames.js";
import {
	DockerManager,
	KILL_PROCESS_GROUP_SCRIPT,
	type OutputListener,
	PGID_SENTINEL,
	PGID_WRAPPER_SCRIPT,
	RECONCILE_RETRY_DELAYS_MS,
	RUNTIME_READY_SENTINEL,
	sanitiseHostname,
	TabNotFoundError,
	TMUX_ATTACH_SCRIPT,
	TMUX_CLIENT_SENTINEL,
	TMUX_CLIENTS_SCRIPT,
} from "./dockerManager.js";
import { logger } from "./logger.js";
import type { SessionManager } from "./sessionManager.js";
import { sanitiseUploadName } from "./uploads.js";

// ── Test harness ────────────────────────────────────────────────────────────

const tick = () => new Promise((r) => setImmediate(r));

// The long-lived attach exec (#444): `bash -c TMUX_ATTACH_SCRIPT st-attach <tab>`,
// which prints its pid and exec's `tmux new-session -A`.
const isAttachCmd = (cmd: string[]): boolean => cmd[0] === "bash" && cmd[2] === TMUX_ATTACH_SCRIPT;

function makeFakeSessions(containerId: string | null = "container-123"): SessionManager {
	const meta = {
		sessionId: "s1",
		userId: "u1",
		name: "test",
		status: "running" as const,
		containerId,
		containerName: "st-test",
		cols: 80,
		rows: 24,
		envVars: {},
		createdAt: new Date(),
		lastConnectedAt: null,
	};
	return {
		getOrThrow: vi.fn(async () => meta),
		get: vi.fn(async () => meta),
		updateConnected: vi.fn(async () => {
			/* noop */
		}),
		updateStatus: vi.fn(async () => {
			/* noop */
		}),
		setContainerId: vi.fn(async () => {
			/* noop */
		}),
		recordContainerGone: vi.fn(async () => {
			/* noop */
		}),
	} as unknown as SessionManager;
}

interface FakeExec {
	start: ReturnType<typeof vi.fn>;
	resize: ReturnType<typeof vi.fn>;
	inspect: ReturnType<typeof vi.fn>;
	_resizes: Array<{ h: number; w: number }>;
	_stream: PassThrough;
	_cmd: string[];
	// `WorkingDir` is captured for #207 round 7 — runPostCreate now
	// pins cwd to the workspace and tests assert it.
	_workingDir: string | undefined;
}

interface FakeContainer {
	exec: ReturnType<typeof vi.fn>;
	_streams: PassThrough[];
	_execs: FakeExec[];
}

// Optional per-test hook that lets the test script one-shot `tmux …` calls.
// The hook receives the cmd and returns the stdout to emit plus an exit code.
// `frames` (when present) wins over `stdout` and lets a test control frame
// boundaries and stream types — the pgid-sentinel tests need a sentinel
// split across stdout frames and stderr arriving ahead of stdout, which a
// single canned stdout string can't express.
type OneShotFrame = { type: 1 | 2; data: string };
type OneShotHook = (cmd: string[]) =>
	| {
			stdout?: string;
			frames?: OneShotFrame[];
			/** null: Docker has not recorded the exit (inspect's `ExitCode: null`). */
			exitCode: number | null;
			/** Park this one-shot until the promise resolves (a Docker exec that runs late). */
			gate?: Promise<void>;
	  }
	| undefined;

function makeFakeContainer(oneShot?: OneShotHook): FakeContainer {
	const streams: PassThrough[] = [];
	const execs: FakeExec[] = [];

	const container = {
		exec: vi.fn(async (opts: { Cmd: string[]; Tty?: boolean; WorkingDir?: string }) => {
			const stream = new PassThrough();
			const resizes: Array<{ h: number; w: number }> = [];
			streams.push(stream);

			// One-shot commands (every Tty:false exec — tmux list-sessions,
			// kill-session, capture-pane, new-session -d, set-option, AND
			// the postCreate `bash -c <cmd>` introduced in #185 / PR
			// 185b2a) don't hijack the stream. If a test supplied a hook,
			// let it decide the stdout + exit code. Attaches (`tmux attach`
			// or the self-healing `tmux new-session -A`) are explicitly
			// NOT one-shots — they keep a long-lived stream open and the
			// test drives output by writing to `container._streams[...]`.
			const isAttach =
				isAttachCmd(opts.Cmd) || (opts.Cmd[0] === "tmux" && opts.Cmd[1] === "attach");
			// Every one-shot exec (capture-pane, kill-session, set-option,
			// new-session -d, bash -c, …) needs SOME canned response —
			// otherwise execOneShot's `await stream.on("end")` hangs the
			// test forever. If the caller provided a hook and it answers
			// for this command, use that; if the hook returns undefined or
			// wasn't provided, default to an empty stdout + exit 0 so
			// tests that don't care about the one-shot machinery don't
			// have to wire up a full oneShot mock just to unblock attach.
			const oneShotResult =
				!isAttach && opts.Tty === false
					? (oneShot?.(opts.Cmd) ?? { stdout: "", exitCode: 0 })
					: undefined;

			const exec: FakeExec = {
				start: vi.fn(async () => {
					if (oneShotResult) {
						const emit = () => {
							// Wrap in Docker multiplexed frames to mirror Tty:false.
							const frames = oneShotResult.frames ?? [
								{ type: 1 as const, data: oneShotResult.stdout ?? "" },
							];
							for (const frame of frames) {
								const payload = Buffer.from(frame.data, "utf-8");
								const header = Buffer.alloc(8);
								header[0] = frame.type;
								header.writeUInt32BE(payload.length, 4);
								stream.write(Buffer.concat([header, payload]));
							}
							stream.end();
						};
						if (oneShotResult.gate) void oneShotResult.gate.then(() => setImmediate(emit));
						else setImmediate(emit);
					}
					return stream;
				}),
				resize: vi.fn(async ({ h, w }: { h: number; w: number }) => {
					resizes.push({ h, w });
				}),
				inspect: vi.fn(async () => ({
					ExitCode: oneShotResult ? oneShotResult.exitCode : 0,
				})),
				_resizes: resizes,
				_stream: stream,
				_cmd: opts.Cmd,
				_workingDir: opts.WorkingDir,
			};
			execs.push(exec);
			return exec;
		}),
		_streams: streams,
		_execs: execs,
	} as unknown as FakeContainer;

	return container;
}

function makeFakeDocker(container: FakeContainer) {
	return { getContainer: vi.fn(() => container) };
}

function makeDocker(opts?: { sessions?: SessionManager; oneShot?: OneShotHook }) {
	const sessions = opts?.sessions ?? makeFakeSessions();
	const container = makeFakeContainer(opts?.oneShot);
	const dm = new DockerManager(sessions);
	// Swap in the fake Dockerode BEFORE any method on `dm` is called. The
	// constructor's default-selection logic now picks between letting
	// docker-modem read DOCKER_HOST (env var present) and pinning to
	// /var/run/docker.sock (env var absent), so the "real" client it
	// instantiated could be aimed at either depending on the runner's
	// environment. The swap is safe regardless because the field is
	// replaced before any code path that would actually open a connection.
	(dm as unknown as { docker: unknown }).docker = makeFakeDocker(container);
	return { dm, container };
}

// ── Tests ───────────────────────────────────────────────────────────────────

// Every attach() fires a capture-pane one-shot in addition to the long-lived
// new-session -A attach, so `container.exec` is called multiple times per
// attach. When the unit under test is the number of distinct SHARED execs
// (i.e. the multiplex guarantee), filter on the attach exec signature.
//
// We count via the mock's call history rather than `_execs`, because a test
// may force container.exec to throw — in that case the exec object is never
// pushed, but the CALL was still made and should be counted.
function countAttachExecs(container: FakeContainer): number {
	const calls = (container.exec as unknown as { mock: { calls: Array<[{ Cmd: string[] }]> } }).mock
		.calls;
	return calls.filter(([opts]) => isAttachCmd(opts.Cmd)).length;
}

// Array.prototype.find typed as `T | undefined` but in tests we often KNOW the
// value exists (the harness spawned it above) and treating it as undefined
// clutters every callsite with `?.` + its downstream undefined-propagation. A
// miss here is a test-harness bug, not a production concern, so throw eagerly.
function mustFind<T>(arr: readonly T[], pred: (v: T) => boolean, label: string): T {
	const found = arr.find(pred);
	if (!found) throw new Error(`expected to find ${label}`);
	return found;
}

const isAttachExec = (e: FakeExec): boolean => isAttachCmd(e._cmd);

// attach() now returns an armed listener (see dockerManager.attach() docs):
// live bytes pile into a tail array until wsHandler calls flushTail(). Tests
// that assert listener behaviour have to flush explicitly to mirror the
// production call-site.
async function attachAndFlush(
	dm: DockerManager,
	sessionId: string,
	attachId: string,
	cols: number,
	rows: number,
	listener: OutputListener,
	tabId: string,
): Promise<{ replay: string | null }> {
	const result = await dm.attach(sessionId, attachId, cols, rows, listener, tabId);
	result.flushTail();
	return { replay: result.replay };
}

describe("DockerManager shared-exec multiplexing", () => {
	it("creates only one shared exec across multiple attaches to the same session", async () => {
		const { dm, container } = makeDocker();

		await dm.attach(
			"s1",
			"a1",
			80,
			24,
			() => {
				/* noop */
			},
			"tab-test",
		);
		await dm.attach(
			"s1",
			"a2",
			80,
			24,
			() => {
				/* noop */
			},
			"tab-test",
		);

		expect(countAttachExecs(container)).toBe(1);
	});

	it("fans each byte of tmux output to each listener exactly once (no N× duplication)", async () => {
		const { dm, container } = makeDocker();
		const a1 = vi.fn();
		const a2 = vi.fn();

		await attachAndFlush(dm, "s1", "a1", 80, 24, a1, "tab-test");
		await attachAndFlush(dm, "s1", "a2", 80, 24, a2, "tab-test");

		// Find the LONG-LIVED attach stream (not any short-lived one-shot
		// streams like capture-pane that attach() also spawns).
		const attachStream = mustFind(container._execs, isAttachExec, "attach exec")._stream;
		attachStream.write("hello");
		await tick();

		expect(a1).toHaveBeenCalledTimes(1);
		expect(a1).toHaveBeenCalledWith("hello");
		expect(a2).toHaveBeenCalledTimes(1);
		expect(a2).toHaveBeenCalledWith("hello");
	});

	// #347 — the LAST client detaching while a joiner's capture-pane is in
	// flight tears down the shared exec the joiner already awaited. Without
	// the post-capture re-check, the joiner registers its listener on that
	// destroyed SharedExec: frozen terminal (no live bytes ever arrive), and
	// write()/resize() silently no-op because the slot is gone from `shared`.
	it("respawns when the last client detaches during a joiner's capture-pane (#347)", async () => {
		const { dm, container } = makeDocker();
		const received: string[] = [];

		await attachAndFlush(
			dm,
			"s1",
			"a1",
			80,
			24,
			() => {
				/* noop */
			},
			"tab-test",
		);
		expect(countAttachExecs(container)).toBe(1);

		// Joiner: start the attach but DON'T await it yet — its capture-pane
		// one-shots complete on macrotasks (setImmediate in the fake), while
		// a1's detach teardown runs earlier on the microtask queue. That
		// reproduces the race interleaving deterministically: the slot is
		// destroyed while the joiner's capture-pane is still in flight.
		const joining = dm.attach("s1", "a2", 80, 24, (d) => received.push(d), "tab-test");
		dm.detach("a1");
		const result = await joining;
		result.flushTail();

		// The re-check respawned a fresh shared exec…
		expect(countAttachExecs(container)).toBe(2);
		// …and the joiner is live on it: bytes written to the NEW attach
		// stream reach its listener. Pre-fix this is where it froze — the
		// listener sat on the destroyed stream and received nothing.
		const attachExecs = container._execs.filter(isAttachExec);
		const freshStream = attachExecs[attachExecs.length - 1]!._stream;
		freshStream.write("post-respawn-bytes");
		await tick();
		expect(received.join("")).toContain("post-respawn-bytes");
	});

	it("serializes concurrent first-attach calls onto a single container.exec()", async () => {
		const { dm, container } = makeDocker();

		// Block exec.start ONLY for the long-lived attach exec so both attaches
		// queue up on the same in-flight spawnSharedExec. Capture-pane one-shots
		// fire later (after await pending resolves) and must be allowed to
		// complete normally — otherwise attach() itself never returns and the
		// test deadlocks.
		let resolveAttachStart: ((val: PassThrough) => void) | null = null;
		const origExec = container.exec;
		container.exec = vi.fn(async (opts: { Cmd: string[] }) => {
			const isAttach = isAttachCmd(opts.Cmd);
			if (!isAttach) {
				// Fall through to the default fake for one-shots.
				return (origExec as (...a: unknown[]) => Promise<FakeExec>).apply(container, [opts]);
			}

			const stream = new PassThrough();
			container._streams.push(stream);
			const exec: FakeExec = {
				start: vi.fn(
					() =>
						new Promise<PassThrough>((r) => {
							resolveAttachStart = r;
						}),
				),
				resize: vi.fn(async () => {
					/* noop */
				}),
				inspect: vi.fn(async () => ({ ExitCode: 0 })),
				_resizes: [],
				_stream: stream,
				_cmd: opts.Cmd,
			};
			container._execs.push(exec);
			return exec;
		}) as typeof origExec;

		const p1 = dm.attach(
			"s1",
			"a1",
			80,
			24,
			() => {
				/* noop */
			},
			"tab-test",
		);
		const p2 = dm.attach(
			"s1",
			"a2",
			80,
			24,
			() => {
				/* noop */
			},
			"tab-test",
		);

		// Both calls are now awaiting the same spawnSharedExec promise — exactly
		// one attach exec has been requested on the wire.
		await tick();
		expect(countAttachExecs(container)).toBe(1);

		resolveAttachStart!(container._streams[0]!);
		await Promise.all([p1, p2]);

		// Still one attach exec after both resolve; the second attach reused
		// the first's shared exec rather than spawning a new one.
		expect(countAttachExecs(container)).toBe(1);
	});

	it("returns the tmux capture-pane snapshot as replay for new attachers without re-sending to existing ones", async () => {
		// Capture-pane replay lets every joiner see the same canonical view of
		// the pane regardless of when they joined. We script the snapshot via
		// the one-shot hook so we don't need a live tmux. display-message is
		// also called now (in parallel) to fetch tmux's actual cursor position
		// so the replay can append a CUP escape — see the
		// "appends cursor position" test below for the cursor-specific
		// invariant.
		const { dm } = makeDocker({
			oneShot: (cmd) => {
				if (cmd[1] === "capture-pane") {
					return { stdout: "line-a\nline-b", exitCode: 0 };
				}
				if (cmd[1] === "display-message") {
					return { stdout: "1;3\n", exitCode: 0 };
				}
				return undefined;
			},
		});
		const a1 = vi.fn();
		const a2 = vi.fn();

		await dm.attach("s1", "a1", 80, 24, a1, "tab-test");
		// a1 has already received its own replay frame via the first attach
		// (captured before any live write). Clear so the post-attach
		// assertion is about what happens to existing clients during a
		// second attach.
		a1.mockClear();

		const { replay } = await dm.attach("s1", "a2", 80, 24, a2, "tab-test");

		// capture-pane stdout with \n promoted to \r\n, plus the CUP escape
		// derived from display-message (1;3 → row 2 col 4 in 1-based ANSI).
		expect(replay).toBe("line-a\r\nline-b\x1b[2;4H");
		// Second attach must not cross-fan to the first listener, and a2
		// receives the replay via its return value (wsHandler, not the
		// listener) so the listener stays unfired.
		expect(a1).not.toHaveBeenCalled();
		expect(a2).not.toHaveBeenCalled();
	});

	it("appends an explicit CUP escape derived from tmux's cursor position", async () => {
		// Without this escape, xterm's local cursor lands one row past the
		// last replay row (each \r\n advances the cursor) — typed input then
		// renders below the visible prompt until tmux happens to redraw. The
		// CUP suffix re-syncs xterm to where tmux says the shell's cursor
		// actually is. tmux's #{cursor_y}/#{cursor_x} are 0-based, ANSI CUP
		// is 1-based — pin the +1 conversion.
		const { dm } = makeDocker({
			oneShot: (cmd) => {
				if (cmd[1] === "capture-pane") return { stdout: "$ ", exitCode: 0 };
				if (cmd[1] === "display-message") return { stdout: "0;2\n", exitCode: 0 };
				return undefined;
			},
		});
		const { replay } = await dm.attach("s1", "a1", 80, 24, vi.fn(), "tab-cur");
		// 0;2 → row 1 col 3 in 1-based ANSI.
		expect(replay).toBe("$ \x1b[1;3H");
	});

	it("falls through to plain snapshot if display-message exits non-zero", async () => {
		// Older tmux, race with `new-session -A`, or a malformed format
		// string can all yield a non-zero exit on display-message. We
		// deliberately accept the trailing-newline drift in that case
		// rather than emit a malformed escape — the user gets the same
		// behaviour as before this fix landed, not a broken one.
		const { dm } = makeDocker({
			oneShot: (cmd) => {
				if (cmd[1] === "capture-pane") return { stdout: "$ ", exitCode: 0 };
				if (cmd[1] === "display-message") return { stdout: "", exitCode: 1 };
				return undefined;
			},
		});
		const { replay } = await dm.attach("s1", "a1", 80, 24, vi.fn(), "tab-cur");
		expect(replay).toBe("$ ");
	});

	it("falls through to plain snapshot if display-message returns unparseable output", async () => {
		const { dm } = makeDocker({
			oneShot: (cmd) => {
				if (cmd[1] === "capture-pane") return { stdout: "$ ", exitCode: 0 };
				if (cmd[1] === "display-message") return { stdout: "garbage\n", exitCode: 0 };
				return undefined;
			},
		});
		const { replay } = await dm.attach("s1", "a1", 80, 24, vi.fn(), "tab-cur");
		expect(replay).toBe("$ ");
	});

	it("resizes the shared exec to min(cols) × min(rows) and recomputes on detach", async () => {
		const { dm, container } = makeDocker();

		await dm.attach(
			"s1",
			"a1",
			80,
			24,
			() => {
				/* noop */
			},
			"tab-test",
		);
		await dm.attach(
			"s1",
			"a2",
			120,
			36,
			() => {
				/* noop */
			},
			"tab-test",
		);
		await dm.attach(
			"s1",
			"a3",
			100,
			30,
			() => {
				/* noop */
			},
			"tab-test",
		);

		const resizes = container._execs[0]!._resizes;
		expect(resizes[resizes.length - 1]).toEqual({ h: 24, w: 80 });

		dm.detach("a1");
		await tick();
		await tick();

		const after = container._execs[0]!._resizes;
		expect(after[after.length - 1]).toEqual({ h: 30, w: 100 });
	});

	it("destroys the shared exec on last detach; next attach respawns and replays the latest capture-pane", async () => {
		// The snapshot the hook returns is a proxy for "whatever tmux currently
		// shows". A real re-attach would re-run capture-pane and see the
		// post-detach screen contents.
		let paneSnapshot = "";
		const { dm, container } = makeDocker({
			oneShot: (cmd) => {
				if (cmd[1] === "capture-pane") return { stdout: paneSnapshot, exitCode: 0 };
				return undefined;
			},
		});

		await dm.attach(
			"s1",
			"a1",
			80,
			24,
			() => {
				/* noop */
			},
			"tab-test",
		);
		const attachStream = mustFind(container._execs, isAttachExec, "attach exec")._stream;
		attachStream.write("abc");
		await tick();

		dm.detach("a1");
		await tick();
		await tick();

		expect(attachStream.destroyed).toBe(true);
		const shared = (dm as unknown as { shared: Map<string, unknown> }).shared;
		expect(shared.has("s1:tab-test")).toBe(false);

		// Simulate tmux now showing "abc" in the pane, then re-attach. The
		// replay should reflect the current pane view.
		paneSnapshot = "abc";
		const a2 = vi.fn();
		const attachExecsBefore = container._execs.filter(isAttachExec).length;
		const { replay } = await dm.attach("s1", "a2", 80, 24, a2, "tab-test");
		const attachExecsAfter = container._execs.filter(isAttachExec).length;
		expect(attachExecsAfter).toBe(attachExecsBefore + 1);
		expect(replay).toBe("abc");
	});

	it("detaches the armed listener when a post-register await throws, so it doesn't orphan", async () => {
		// The armed bufferedListener is installed in s.listeners BEFORE we
		// await recomputeSize / updateConnected. A throw from either would
		// leak the listener — it would keep piling bytes into a tail array
		// that nothing ever drains — unless attach() explicitly tears down
		// on failure. Simulate that by making updateConnected reject.
		const sessions = makeFakeSessions();
		(sessions.updateConnected as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
			new Error("db down"),
		);
		const { dm, container } = makeDocker({ sessions });

		await expect(
			dm.attach(
				"s1",
				"a1",
				80,
				24,
				() => {
					/* noop */
				},
				"tab-test",
			),
		).rejects.toThrow("db down");
		// detach() schedules the listeners.delete on a microtask via
		// pending.then, so wait one tick before asserting. The "last
		// listener gone" branch also does `if (this.shared.get(key) === pending)
		// this.shared.delete(key)` via another microtask, hence two ticks.
		await tick();
		await tick();

		const shared = (dm as unknown as { shared: Map<string, unknown> }).shared;
		// Since this was the only listener, detach's "last client gone" branch
		// fires: listeners.size === 0 → shared entry cleared, stream destroyed.
		// This is the strongest form of "listener not orphaned": the whole
		// bucket the listener lived in is gone.
		expect(shared.has("s1:tab-test")).toBe(false);

		// keyOf mapping for the failed attach is cleared too.
		expect((dm as unknown as { keyOf: Map<string, string> }).keyOf.has("a1")).toBe(false);

		// The attach stream should have been destroyed as part of the
		// last-listener teardown.
		const attachStream = mustFind(container._execs, isAttachExec, "attach exec")._stream;
		expect(attachStream.destroyed).toBe(true);
	});

	it("clears the shared slot when spawnSharedExec rejects so retries succeed", async () => {
		const { dm, container } = makeDocker();

		// Make the first ATTACH container.exec call throw, then let subsequent
		// calls (attaches and one-shots alike) succeed normally.
		let rejectedOnce = false;
		const origExec = container.exec;
		container.exec = vi.fn(async (opts: { Cmd: string[] }) => {
			const isAttach = isAttachCmd(opts.Cmd);
			if (isAttach && !rejectedOnce) {
				rejectedOnce = true;
				throw new Error("kaboom");
			}
			return (origExec as (...a: unknown[]) => Promise<FakeExec>).apply(container, [opts]);
		}) as typeof origExec;

		await expect(
			dm.attach(
				"s1",
				"a1",
				80,
				24,
				() => {
					/* noop */
				},
				"tab-test",
			),
		).rejects.toThrow("kaboom");
		// Let the .catch handler clear the slot.
		await tick();

		await dm.attach(
			"s1",
			"a2",
			80,
			24,
			() => {
				/* noop */
			},
			"tab-test",
		);
		// One throw + one success = two attach execs requested.
		expect(countAttachExecs(container)).toBe(2);
	});
});

describe("DockerManager tabs", () => {
	it("attaches to different tabs on separate execs and doesn't cross-fan-out", async () => {
		const { dm, container } = makeDocker();
		const aListener = vi.fn();
		const bListener = vi.fn();

		await attachAndFlush(dm, "s1", "a1", 80, 24, aListener, "tab-a");
		await attachAndFlush(dm, "s1", "b1", 80, 24, bListener, "tab-b");

		// Two separate attach execs, each via self-healing `tmux new-session -A`
		// (see dockerManager.ts: same Cmd creates-or-attaches so a dead tmux
		// server doesn't fail the user's click on a stale tab). Each attach()
		// ALSO fires a capture-pane one-shot, so container.exec runs 4× total.
		const attachExecs = container._execs.filter(isAttachExec);
		expect(attachExecs).toHaveLength(2);
		expect(attachExecs[0]!._cmd).toEqual(["bash", "-c", TMUX_ATTACH_SCRIPT, "st-attach", "tab-a"]);
		expect(attachExecs[0]!._cmd).toContain("tab-a");
		expect(attachExecs[1]!._cmd).toEqual(["bash", "-c", TMUX_ATTACH_SCRIPT, "st-attach", "tab-b"]);
		expect(attachExecs[1]!._cmd).toContain("tab-b");

		// tab-a's stream emits — only tab-a's listener fires.
		const execA = attachExecs.find((e) => e._cmd.includes("tab-a"))!;
		const execB = attachExecs.find((e) => e._cmd.includes("tab-b"))!;
		execA._stream.write("hello-a");
		execB._stream.write("hello-b");
		await tick();

		expect(aListener).toHaveBeenCalledTimes(1);
		expect(aListener).toHaveBeenCalledWith("hello-a");
		expect(bListener).toHaveBeenCalledTimes(1);
		expect(bListener).toHaveBeenCalledWith("hello-b");
	});

	it("listTabs parses tab-separated tmux list-sessions output", async () => {
		const { dm } = makeDocker({
			oneShot: (cmd) => {
				if (cmd[1] === "list-sessions") {
					return {
						stdout: "tab-00000001\tshell\t1700000000\ntab-abc12345\tclaude\t1700000050\n",
						exitCode: 0,
					};
				}
				return undefined;
			},
		});

		const tabs = await dm.listTabs("s1");
		expect(tabs).toEqual([
			{ tabId: "tab-00000001", label: "shell", createdAt: 1700000000 },
			{ tabId: "tab-abc12345", label: "claude", createdAt: 1700000050 },
		]);
	});

	it("listTabs returns [] when tmux reports no server running", async () => {
		const { dm } = makeDocker({
			oneShot: () => ({ stdout: "no server running on /tmp/tmux-.../default\n", exitCode: 1 }),
		});
		expect(await dm.listTabs("s1")).toEqual([]);
	});

	it("createTab runs new-session + set-option and returns the created Tab", async () => {
		const calls: string[][] = [];
		const { dm } = makeDocker({
			oneShot: (cmd) => {
				calls.push(cmd);
				return { stdout: "", exitCode: 0 };
			},
		});

		const tab = await dm.createTab("s1", "git");

		// 8 random bytes → 16 hex chars (#150).
		expect(tab.tabId).toMatch(/^tab-[0-9a-f]{16}$/);
		expect(tab.label).toBe("git");
		expect(tab.createdAt).toBeGreaterThan(0);

		// tmux new-session then set-option @tab-label
		expect(calls[0]?.slice(0, 3)).toEqual(["tmux", "new-session", "-d"]);
		expect(calls[0]).toContain(tab.tabId);
		// New tabs must start in the workspace bind mount, not the image's
		// /home/developer WORKDIR — otherwise the user lands next to
		// entrypoint.sh instead of in their project files.
		expect(calls[0]).toContain("-c");
		expect(calls[0]).toContain("/home/developer/workspace");
		expect(calls[1]?.slice(0, 2)).toEqual(["tmux", "set-option"]);
		expect(calls[1]).toContain("@tab-label");
		expect(calls[1]).toContain("git");
	});

	it("deleteTab kills the tmux session and clears in-memory state for that tab", async () => {
		// Pre-populate an attach on tab-x so we can verify teardown.
		const { dm, container } = makeDocker({
			oneShot: () => ({ stdout: "", exitCode: 0 }),
		});

		await dm.attach(
			"s1",
			"a1",
			80,
			24,
			() => {
				/* noop */
			},
			"tab-x",
		);

		const bufKey = "s1:tab-x";
		expect((dm as unknown as { shared: Map<string, unknown> }).shared.has(bufKey)).toBe(true);

		await dm.deleteTab("s1", "tab-x");
		await tick();

		// tmux kill-session got called with the right target.
		const killCmd = mustFind(
			container._execs,
			(e) => e._cmd.includes("kill-session"),
			"kill-session exec",
		);
		expect(killCmd._cmd).toEqual(["tmux", "kill-session", "-t", "tab-x"]);

		// The shared exec slot for that tab is gone.
		expect((dm as unknown as { shared: Map<string, unknown> }).shared.has(bufKey)).toBe(false);
		// keyOf mapping for the detached attach is cleared.
		expect((dm as unknown as { keyOf: Map<string, string> }).keyOf.has("a1")).toBe(false);
	});
});

describe("DockerManager.searchTabHistory (#357)", () => {
	function makeCapturingDocker(hook?: (cmd: string[]) => { stdout: string; exitCode: number }) {
		const calls: string[][] = [];
		const { dm } = makeDocker({
			oneShot: (cmd) => {
				calls.push(cmd);
				return hook?.(cmd) ?? { stdout: "", exitCode: 0 };
			},
		});
		return { dm, calls };
	}

	it("search: enters copy-mode then sends search-backward, as separate argv calls", async () => {
		const { dm, calls } = makeCapturingDocker();

		// A query starting with "-" pins the `--` option terminator: without
		// it, tmux would parse the query as send-keys flags.
		await dm.searchTabHistory("s1", "tab-x", "search", "-error: foo");

		expect(calls).toEqual([
			["tmux", "copy-mode", "-t", "tab-x"],
			["tmux", "send-keys", "-t", "tab-x", "-X", "search-backward", "--", "-error: foo"],
		]);
	});

	it("next: sends search-again", async () => {
		const { dm, calls } = makeCapturingDocker();
		await dm.searchTabHistory("s1", "tab-x", "next");
		expect(calls).toEqual([["tmux", "send-keys", "-t", "tab-x", "-X", "search-again"]]);
	});

	it("prev: sends search-reverse", async () => {
		const { dm, calls } = makeCapturingDocker();
		await dm.searchTabHistory("s1", "tab-x", "prev");
		expect(calls).toEqual([["tmux", "send-keys", "-t", "tab-x", "-X", "search-reverse"]]);
	});

	it("exit: sends cancel", async () => {
		const { dm, calls } = makeCapturingDocker();
		await dm.searchTabHistory("s1", "tab-x", "exit");
		expect(calls).toEqual([["tmux", "send-keys", "-t", "tab-x", "-X", "cancel"]]);
	});

	it("search: throws TabNotFoundError when copy-mode can't find the tmux session", async () => {
		const { dm, calls } = makeCapturingDocker(() => ({
			stdout: "can't find session: tab-x\n",
			exitCode: 1,
		}));
		await expect(dm.searchTabHistory("s1", "tab-x", "search", "foo")).rejects.toBeInstanceOf(
			TabNotFoundError,
		);
		// The failed copy-mode must short-circuit — no search-backward after.
		expect(calls).toEqual([["tmux", "copy-mode", "-t", "tab-x"]]);
	});

	it("next: throws TabNotFoundError when the tmux session is gone", async () => {
		const { dm } = makeCapturingDocker(() => ({
			stdout: "can't find session: tab-x\n",
			exitCode: 1,
		}));
		await expect(dm.searchTabHistory("s1", "tab-x", "next")).rejects.toBeInstanceOf(
			TabNotFoundError,
		);
	});

	it("next/exit: treats a 'not in a mode' failure as a benign no-op", async () => {
		// The user left copy-mode from the terminal itself (q / Enter)
		// between searches — nothing to step or cancel, not an error.
		const { dm } = makeCapturingDocker(() => ({ stdout: "not in a mode\n", exitCode: 1 }));
		await expect(dm.searchTabHistory("s1", "tab-x", "next")).resolves.toBeUndefined();
		await expect(dm.searchTabHistory("s1", "tab-x", "exit")).resolves.toBeUndefined();
	});

	it("next/prev/exit: any OTHER non-zero tmux failure throws instead of silently 204ing (PR #405 SHOULD-FIX)", async () => {
		// A swallowed unexpected error would let the route 204, the
		// search bar advance its last-submitted state, and the user keep
		// stepping a dead search with zero feedback.
		const { dm } = makeCapturingDocker(() => ({
			stdout: "server version mismatch\n",
			exitCode: 1,
		}));
		await expect(dm.searchTabHistory("s1", "tab-x", "next")).rejects.toThrow(
			/tmux search-again failed: server version mismatch/,
		);
		await expect(dm.searchTabHistory("s1", "tab-x", "exit")).rejects.toThrow(/tmux cancel failed/);
	});

	it("search: a send-keys failure after successful copy-mode surfaces as a plain error", async () => {
		const { dm } = makeCapturingDocker((cmd) =>
			cmd[1] === "send-keys"
				? { stdout: "unknown command\n", exitCode: 1 }
				: { stdout: "", exitCode: 0 },
		);
		await expect(dm.searchTabHistory("s1", "tab-x", "search", "foo")).rejects.toThrow(
			/tmux search failed/,
		);
	});
});

describe("DockerManager.reconcile", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});
	// dbQuery is a module-level mock; reset between tests so a mockResolvedValueOnce
	// from one test can't bleed into the next (or into any future test elsewhere
	// that touches reconcile).
	beforeEach(() => {
		dbStubs.dbQuery.mockReset();
		dbStubs.dbQuery.mockResolvedValue({ results: [], meta: { changes: 0 } });
		// The image-pin boot pass (imagePins.ts) has its own tests; these
		// fakes have no image API and count warns, so it is stubbed here.
		vi.spyOn(DockerManager.prototype, "pinAllSessionImages").mockResolvedValue(undefined);
	});

	function makeDockerWithInspectError(err: Error & { statusCode?: number }): {
		dm: DockerManager;
		sessions: SessionManager;
	} {
		const sessions = makeFakeSessions();
		const dm = new DockerManager(sessions);
		(dm as unknown as { docker: unknown }).docker = {
			getContainer: vi.fn(() => ({
				inspect: vi.fn(async () => {
					throw err;
				}),
			})),
		};
		return { dm, sessions };
	}

	it("atomically clears container_id and sets status=stopped on 404", async () => {
		const err = Object.assign(new Error("No such container"), { statusCode: 404 });
		const { dm, sessions } = makeDockerWithInspectError(err);
		dbStubs.dbQuery.mockResolvedValueOnce({
			results: [{ session_id: "s1", container_id: "container-123" }],
			meta: { changes: 0 },
		});

		await dm.reconcile();

		// Single atomic write — no separate setContainerId / updateStatus pair
		// that a crash between could split.
		expect(sessions.recordContainerGone).toHaveBeenCalledWith("s1");
		expect(sessions.setContainerId).not.toHaveBeenCalled();
		expect(sessions.updateStatus).not.toHaveBeenCalled();
	});

	it("preserves container_id on non-404 inspect failure (transient daemon error)", async () => {
		// No statusCode — simulates a daemon-unreachable / socket error where
		// the container may well still be alive. Nulling the id here would
		// orphan it (no database row points at it, so nothing ever cleans it up).
		const { dm, sessions } = makeDockerWithInspectError(new Error("ECONNREFUSED"));
		dbStubs.dbQuery.mockResolvedValueOnce({
			results: [{ session_id: "s1", container_id: "container-123" }],
			meta: { changes: 0 },
		});

		await dm.reconcile();
		dm.stopReconcileRetry();

		expect(sessions.recordContainerGone).not.toHaveBeenCalled();
		expect(sessions.setContainerId).not.toHaveBeenCalled();
		// #1480: the container is unless-stopped and likely alive — the row
		// stays running (ACP supervision and the idle sweeper read it).
		expect(sessions.updateStatus).not.toHaveBeenCalled();
		const del = dbStubs.dbQuery.mock.calls.find((c) =>
			/DELETE FROM sessions_port_mappings/.test(c[0] as string),
		);
		expect(del?.[1]).toEqual(["s1"]);
		expect(dm.getReconcileStats().errorsSinceBoot).toBe(1);
	});

	it("re-inspects uninspectable sessions on a backoff and resyncs once Docker answers (#1480)", async () => {
		vi.useFakeTimers();
		try {
			const sessions = makeFakeSessions();
			const dm = new DockerManager(sessions);
			const inspect = vi
				.fn()
				.mockRejectedValueOnce(new Error("ECONNREFUSED"))
				.mockRejectedValueOnce(new Error("ECONNREFUSED"))
				.mockResolvedValue({ State: { Running: true }, HostConfig: {} });
			(dm as unknown as { docker: unknown }).docker = {
				getContainer: vi.fn(() => ({ inspect })),
			};
			const rows = {
				results: [{ session_id: "s1", container_id: "c1" }],
				meta: { changes: 0 },
			};
			dbStubs.dbQuery.mockImplementation(async (sql: string) =>
				/WHERE status = 'running'/.test(sql) ? rows : { results: [], meta: { changes: 0 } },
			);

			await dm.reconcile();
			expect(inspect).toHaveBeenCalledTimes(1);
			// Started between passes: its /start already settled it, not the retry's.
			rows.results.push({ session_id: "s-other", container_id: "c2" });

			await vi.advanceTimersByTimeAsync(RECONCILE_RETRY_DELAYS_MS[0]);
			expect(inspect).toHaveBeenCalledTimes(2); // still down; only s1
			await vi.advanceTimersByTimeAsync(RECONCILE_RETRY_DELAYS_MS[1]);
			expect(inspect).toHaveBeenCalledTimes(3); // answers: running

			expect(sessions.updateStatus).not.toHaveBeenCalled();
			expect(dm.getReconcileStats().errorsSinceBoot).toBe(2);
			// Settled: nothing else is scheduled.
			await vi.advanceTimersByTimeAsync(10 * 60_000);
			expect(inspect).toHaveBeenCalledTimes(3);
		} finally {
			vi.useRealTimers();
		}
	});

	it("gives up after the last retry, leaving the row running", async () => {
		vi.useFakeTimers();
		try {
			const { dm, sessions } = makeDockerWithInspectError(new Error("ECONNREFUSED"));
			dbStubs.dbQuery.mockResolvedValue({
				results: [{ session_id: "s1", container_id: "c1" }],
				meta: { changes: 0 },
			});
			await dm.reconcile();
			for (const d of RECONCILE_RETRY_DELAYS_MS) await vi.advanceTimersByTimeAsync(d);
			await vi.advanceTimersByTimeAsync(10 * 60_000);
			expect(dm.getReconcileStats().errorsSinceBoot).toBe(1 + RECONCILE_RETRY_DELAYS_MS.length);
			expect(sessions.updateStatus).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});

	it("stopReconcileRetry cancels a pending retry (shutdown)", async () => {
		vi.useFakeTimers();
		try {
			const { dm } = makeDockerWithInspectError(new Error("ECONNREFUSED"));
			dbStubs.dbQuery.mockResolvedValueOnce({
				results: [{ session_id: "s1", container_id: "c1" }],
				meta: { changes: 0 },
			});
			await dm.reconcile();
			dm.stopReconcileRetry();
			await vi.advanceTimersByTimeAsync(10 * 60_000);
			expect(dm.getReconcileStats().errorsSinceBoot).toBe(1);
		} finally {
			vi.useRealTimers();
		}
	});

	// Issue-#15 hardening migration. The warn fires for any pre-hardened
	// container reconcile sees, regardless of running state — operators who
	// stopped sessions before redeploying still need the heads-up at boot.
	function makeDockerWithInspectResult(info: {
		State: { Running: boolean };
		HostConfig: { CapDrop?: string[]; SecurityOpt?: string[] };
	}): { dm: DockerManager; sessions: SessionManager } {
		const sessions = makeFakeSessions();
		const dm = new DockerManager(sessions);
		(dm as unknown as { docker: unknown }).docker = {
			getContainer: vi.fn(() => ({
				inspect: vi.fn(async () => info),
			})),
		};
		return { dm, sessions };
	}

	it("warns when reconcile inspects a running pre-#15 container (no CapDrop/SecurityOpt)", async () => {
		const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});
		const { dm, sessions } = makeDockerWithInspectResult({
			State: { Running: true },
			HostConfig: { CapDrop: [], SecurityOpt: [] },
		});
		dbStubs.dbQuery.mockResolvedValueOnce({
			results: [{ session_id: "s1", container_id: "container-old" }],
			meta: { changes: 0 },
		});

		await dm.reconcile();

		expect(warnSpy).toHaveBeenCalledTimes(1);
		expect(warnSpy.mock.calls[0]?.[0]).toMatch(/predates current hardening/);
		expect(warnSpy.mock.calls[0]?.[0]).toMatch(/session s1/);
		// Running container — reconcile shouldn't flip status.
		expect(sessions.updateStatus).not.toHaveBeenCalled();
		warnSpy.mockRestore();
	});

	it("warns even when the pre-#15 container is stopped at reconcile time", async () => {
		// reconcile() queries WHERE status = 'running', so this exercises the
		// case where the database still says 'running' but the Docker process is down
		// (external `docker stop`, OOM kill, host reboot mid-flight). The
		// warn must fire regardless of Docker's State.Running so the
		// migration footgun surfaces even on containers that happen to be
		// dead at reconcile time — they'll be respawned later, and the
		// operator needs to know the old image is involved.
		const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});
		const { dm, sessions } = makeDockerWithInspectResult({
			State: { Running: false },
			HostConfig: { CapDrop: [], SecurityOpt: [] },
		});
		dbStubs.dbQuery.mockResolvedValueOnce({
			results: [{ session_id: "s2", container_id: "container-old-stopped" }],
			meta: { changes: 0 },
		});

		await dm.reconcile();

		expect(warnSpy).toHaveBeenCalledTimes(1);
		expect(warnSpy.mock.calls[0]?.[0]).toMatch(/session s2/);
		expect(sessions.updateStatus).toHaveBeenCalledWith("s2", "stopped");
		warnSpy.mockRestore();
	});

	it("does not warn for properly hardened containers", async () => {
		const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});
		const { dm } = makeDockerWithInspectResult({
			State: { Running: true },
			HostConfig: { CapDrop: ["ALL"], SecurityOpt: ["no-new-privileges:true"], Init: true },
		});
		dbStubs.dbQuery.mockResolvedValueOnce({
			results: [{ session_id: "s3", container_id: "container-new" }],
			meta: { changes: 0 },
		});

		await dm.reconcile();

		expect(warnSpy).not.toHaveBeenCalled();
		warnSpy.mockRestore();
	});

	// ── #190 PR 190b — port-mapping resync ─────────────────────────────

	function makeDockerWithInspectAndPorts(info: {
		State: { Running: boolean };
		HostConfig: { CapDrop?: string[]; SecurityOpt?: string[] };
		NetworkSettings?: {
			Ports?: Record<string, Array<{ HostPort: string }> | null>;
		};
	}): { dm: DockerManager; sessions: SessionManager } {
		const sessions = makeFakeSessions();
		const dm = new DockerManager(sessions);
		(dm as unknown as { docker: unknown }).docker = {
			getContainer: vi.fn(() => ({
				inspect: vi.fn(async () => info),
			})),
		};
		return { dm, sessions };
	}

	it("rewrites sessions_port_mappings from config on a still-running container", async () => {
		// Direct-proxy switch: reconcile resyncs the exposed set from the
		// declarative config (source of truth), not from inspect's host
		// ports. The container's NetworkSettings.Ports is irrelevant now.
		const { dm } = makeDockerWithInspectAndPorts({
			State: { Running: true },
			HostConfig: { CapDrop: ["ALL"], SecurityOpt: ["no-new-privileges:true"], Init: true },
		});
		dbStubs.dbQuery.mockResolvedValueOnce({
			results: [{ session_id: "s-running", container_id: "container-running" }],
			meta: { changes: 0 },
		});
		// The running branch loads session config (getSessionConfig) to
		// get the declared ports + per-port public flag.
		dbStubs.dbQuery.mockResolvedValueOnce({
			results: [
				{
					session_id: "s-running",
					ports_json: JSON.stringify([
						{ container: 3000, public: false },
						{ container: 5500, public: true },
					]),
					allow_privileged_ports: null,
				},
			],
			meta: { changes: 0 },
		});

		await dm.reconcile();

		// The reconcile path issues setPortMappings → DELETE + 2 INSERTs
		// against sessions_port_mappings.
		const portCalls = dbStubs.dbQuery.mock.calls.filter((c) =>
			(c[0] as string).match(/sessions_port_mappings/),
		);
		const deleteCall = portCalls.find((c) =>
			(c[0] as string).match(/^DELETE FROM sessions_port_mappings/),
		);
		const insertCalls = portCalls.filter((c) =>
			(c[0] as string).match(/^INSERT INTO sessions_port_mappings/),
		);
		expect(deleteCall?.[1]).toEqual(["s-running"]);
		expect(insertCalls).toHaveLength(2);
		// Args: session_id, container_port, host_port (vestigial = container
		// port), is_public (folded from config: 0 private, 1 public).
		expect(insertCalls[0]?.[1]).toEqual(["s-running", 3000, 3000, 0]);
		expect(insertCalls[1]?.[1]).toEqual(["s-running", 5500, 5500, 1]);
	});

	it("clears port mappings when reconcile finds the container stopped", async () => {
		const { dm, sessions } = makeDockerWithInspectAndPorts({
			State: { Running: false },
			HostConfig: { CapDrop: ["ALL"], SecurityOpt: ["no-new-privileges:true"], Init: true },
			NetworkSettings: { Ports: {} },
		});
		dbStubs.dbQuery.mockResolvedValueOnce({
			results: [{ session_id: "s-stopped", container_id: "container-stopped" }],
			meta: { changes: 0 },
		});

		await dm.reconcile();

		expect(sessions.updateStatus).toHaveBeenCalledWith("s-stopped", "stopped");
		const deleteCall = dbStubs.dbQuery.mock.calls.find(
			(c) =>
				(c[0] as string).match(/^DELETE FROM sessions_port_mappings/) &&
				(c[1] as unknown[])?.[0] === "s-stopped",
		);
		expect(deleteCall).toBeDefined();
	});

	it("clears port mappings on the no-container_id branch", async () => {
		const sessions = makeFakeSessions();
		const dm = new DockerManager(sessions);
		(dm as unknown as { docker: unknown }).docker = { getContainer: vi.fn() };
		dbStubs.dbQuery.mockResolvedValueOnce({
			results: [{ session_id: "s-noid", container_id: null }],
			meta: { changes: 0 },
		});

		await dm.reconcile();

		expect(sessions.updateStatus).toHaveBeenCalledWith("s-noid", "stopped");
		const deleteCall = dbStubs.dbQuery.mock.calls.find(
			(c) =>
				(c[0] as string).match(/^DELETE FROM sessions_port_mappings/) &&
				(c[1] as unknown[])?.[0] === "s-noid",
		);
		expect(deleteCall).toBeDefined();
	});

	it("clears port mappings on the 404-container-gone branch", async () => {
		const err = Object.assign(new Error("No such container"), { statusCode: 404 });
		const { dm } = makeDockerWithInspectError(err);
		dbStubs.dbQuery.mockResolvedValueOnce({
			results: [{ session_id: "s-gone", container_id: "container-dead" }],
			meta: { changes: 0 },
		});

		await dm.reconcile();

		const deleteCall = dbStubs.dbQuery.mock.calls.find(
			(c) =>
				(c[0] as string).match(/^DELETE FROM sessions_port_mappings/) &&
				(c[1] as unknown[])?.[0] === "s-gone",
		);
		expect(deleteCall).toBeDefined();
	});

	// ── reconcile counters (#241b) ─────────────────────────────────────

	it("getReconcileStats returns initial state before any reconcile call", () => {
		const sessions = makeFakeSessions();
		const dm = new DockerManager(sessions);
		expect(dm.getReconcileStats()).toEqual({
			lastRunAt: null,
			sessionsCheckedSinceBoot: 0,
			errorsSinceBoot: 0,
		});
	});

	it("reconcile stamps lastRunAt to Date.now() and bumps sessionsCheckedSinceBoot for each row", async () => {
		// Match the IdleSweeper.getStats lastSweepAt test shape (frozen
		// clock, exact equality) so a regression that wires the stamp
		// to a different time source (`performance.now()`, a stale
		// captured value) is caught. Note: this does NOT pin the stamp
		// ordering relative to the await — both Date.now() before and
		// after the await return the same frozen value. Pinning the
		// before/after ordering would require a time source that
		// advances between synchronous calls, which neither subsystem
		// implements today.
		vi.useFakeTimers();
		try {
			const frozen = 1_700_000_000_000;
			vi.setSystemTime(frozen);
			const sessions = makeFakeSessions();
			const dm = new DockerManager(sessions);
			(dm as unknown as { docker: unknown }).docker = { getContainer: vi.fn() };
			dbStubs.dbQuery.mockResolvedValueOnce({
				results: [
					{ session_id: "s1", container_id: null },
					{ session_id: "s2", container_id: null },
					{ session_id: "s3", container_id: null },
				],
				meta: { changes: 0 },
			});

			await dm.reconcile();

			const stats = dm.getReconcileStats();
			expect(stats.sessionsCheckedSinceBoot).toBe(3);
			expect(stats.lastRunAt).toBe(frozen);
		} finally {
			vi.useRealTimers();
		}
	});

	it("errorsSinceBoot increments on transient inspect failures, NOT on 404s", async () => {
		// 404 = "container is genuinely gone" = expected path for soft-deleted
		// sessions, NOT an error. Transient (no statusCode) = real error.
		const transient = new Error("ECONNREFUSED");
		const fourOhFour = Object.assign(new Error("No such container"), { statusCode: 404 });
		const sessions = makeFakeSessions();
		const dm = new DockerManager(sessions);
		let firstCall = true;
		(dm as unknown as { docker: unknown }).docker = {
			getContainer: vi.fn(() => ({
				inspect: vi.fn(async () => {
					if (firstCall) {
						firstCall = false;
						throw transient;
					}
					throw fourOhFour;
				}),
			})),
		};
		dbStubs.dbQuery.mockResolvedValueOnce({
			results: [
				{ session_id: "s-transient", container_id: "container-1" },
				{ session_id: "s-gone", container_id: "container-2" },
			],
			meta: { changes: 0 },
		});

		await dm.reconcile();
		dm.stopReconcileRetry();

		// 1 transient → counter == 1. 404 path stays out of the count.
		expect(dm.getReconcileStats().errorsSinceBoot).toBe(1);
		expect(dm.getReconcileStats().sessionsCheckedSinceBoot).toBe(2);
	});

	it("counters accumulate across multiple reconcile calls", async () => {
		const sessions = makeFakeSessions();
		const dm = new DockerManager(sessions);
		(dm as unknown as { docker: unknown }).docker = { getContainer: vi.fn() };
		// First reconcile: 2 sessions.
		dbStubs.dbQuery.mockResolvedValueOnce({
			results: [
				{ session_id: "s1", container_id: null },
				{ session_id: "s2", container_id: null },
			],
			meta: { changes: 0 },
		});
		await dm.reconcile();
		expect(dm.getReconcileStats().sessionsCheckedSinceBoot).toBe(2);

		// Second reconcile: 1 session. Counter should be 3 total, not reset.
		dbStubs.dbQuery.mockResolvedValueOnce({
			results: [{ session_id: "s3", container_id: null }],
			meta: { changes: 0 },
		});
		await dm.reconcile();
		expect(dm.getReconcileStats().sessionsCheckedSinceBoot).toBe(3);
	});
});

describe("DockerManager.startContainer", () => {
	// Case 2 (containerId on file, container exists in Docker) is the
	// interactive `POST /api/sessions/:id/start` path. A pre-#15 container
	// reached this way must surface the same warn as reconcile so a future
	// refactor can't silently drop the call.
	it("warns when starting an existing pre-#15 container (Case 2)", async () => {
		const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});
		const sessions = makeFakeSessions();
		const dm = new DockerManager(sessions);
		(dm as unknown as { docker: unknown }).docker = {
			getContainer: vi.fn(() => ({
				inspect: vi.fn(async () => ({
					State: { Running: false },
					HostConfig: { CapDrop: [], SecurityOpt: [] },
				})),
				start: vi.fn(async () => {
					/* started */
				}),
			})),
		};

		await dm.startContainer("s1");

		expect(warnSpy).toHaveBeenCalledTimes(1);
		expect(warnSpy.mock.calls[0]?.[0]).toMatch(/predates current hardening/);
		expect(warnSpy.mock.calls[0]?.[0]).toMatch(/session s1/);
		expect(sessions.updateStatus).toHaveBeenCalledWith("s1", "running");
		warnSpy.mockRestore();
	});

	// #190 (direct-proxy switch). The Case-2 path restarts a stopped
	// container. `stopContainer` already cleared the mapping table, so
	// without a post-start rewrite the dispatcher would 404 every proxied
	// port until reconcile() runs — the most common lifecycle path for a
	// session with declared ports. Mappings now come from config (the
	// source of truth), so there is no post-start re-inspect.
	it("refreshes sessions_port_mappings from config after restarting a stopped Case-2 container", async () => {
		const sessions = makeFakeSessions();
		const dm = new DockerManager(sessions);
		// Config load (getSessionConfig) is the first database call in
		// startContainer — seed the declared ports.
		dbStubs.dbQuery.mockResolvedValueOnce({
			results: [
				{
					session_id: "s1",
					ports_json: JSON.stringify([{ container: 3000, public: false }]),
					allow_privileged_ports: null,
				},
			],
			meta: { changes: 0 },
		});
		// A single inspect (the pre-start State check). Post-start no longer
		// re-inspects — the exposed set is derived from config, not host ports.
		const inspect = vi.fn(async () => ({
			State: { Running: false },
			HostConfig: { CapDrop: ["ALL"], SecurityOpt: ["no-new-privileges:true"], Init: true },
		}));
		const start = vi.fn(async () => {
			/* started */
		});
		(dm as unknown as { docker: unknown }).docker = {
			getContainer: vi.fn(() => ({ inspect, start })),
		};

		await dm.startContainer("s1");

		expect(start).toHaveBeenCalledTimes(1);
		expect(inspect).toHaveBeenCalledTimes(1);
		// setPortMappings → DELETE then INSERT. Args: session_id,
		// container_port, host_port (vestigial = container port), is_public.
		const insertCall = dbStubs.dbQuery.mock.calls.find((c) =>
			(c[0] as string).match(/^INSERT INTO sessions_port_mappings/),
		);
		expect(insertCall?.[1]).toEqual(["s1", 3000, 3000, 0]);
	});

	// #1525: a failed session_configs read used to be swallowed into "no
	// config" and the container started without its env vars, secrets and
	// caps — a running session missing DATABASE_URL, with only a warn log.
	it("a failed config read fails the start: nothing is started and the status is not touched", async () => {
		const sessions = makeFakeSessions();
		const dm = new DockerManager(sessions);
		dbStubs.dbQuery.mockRejectedValueOnce(new Error("database is locked"));
		const inspect = vi.fn(async () => ({
			State: { Running: false },
			HostConfig: { CapDrop: ["ALL"], SecurityOpt: ["no-new-privileges:true"], Init: true },
		}));
		const start = vi.fn(async () => {});
		(dm as unknown as { docker: unknown }).docker = {
			getContainer: vi.fn(() => ({ inspect, start })),
		};

		await expect(dm.startContainer("s1")).rejects.toThrow("database is locked");
		expect(start).not.toHaveBeenCalled();
		expect(sessions.updateStatus).not.toHaveBeenCalled();
	});

	// Sub-branch: container was already running (e.g. operator did
	// `docker start` out-of-band before the user clicked Start). The database
	// row from the original spawn / last reconcile is still valid;
	// re-inspecting would be a wasted round-trip.
	it("does NOT re-inspect when the Case-2 container was already running", async () => {
		const sessions = makeFakeSessions();
		const dm = new DockerManager(sessions);
		const inspect = vi.fn(async () => ({
			State: { Running: true },
			HostConfig: { CapDrop: ["ALL"], SecurityOpt: ["no-new-privileges:true"], Init: true },
			NetworkSettings: { Ports: {} },
		}));
		const start = vi.fn(async () => {
			/* unused */
		});
		(dm as unknown as { docker: unknown }).docker = {
			getContainer: vi.fn(() => ({ inspect, start })),
		};

		// Reset dbQuery mock so any leftover reconcile-test calls don't
		// poison the "no port-mapping calls for s1" assertion below.
		dbStubs.dbQuery.mockClear();

		await dm.startContainer("s1");

		expect(start).not.toHaveBeenCalled();
		expect(inspect).toHaveBeenCalledTimes(1);
		// No setPortMappings call — the existing database row stands.
		const portMappingCalls = dbStubs.dbQuery.mock.calls.filter((c) =>
			(c[0] as string).match(/sessions_port_mappings/),
		);
		expect(portMappingCalls).toEqual([]);
	});
});

describe("DockerManager constructor", () => {
	// The constructor's default-selection logic — pass `{ socketPath: '/var/
	// run/docker.sock' }` when DOCKER_HOST is unset, and `undefined` when it
	// IS set so docker-modem reads the URL from the env — is trivial in
	// shape but load-bearing for the optional docker-socket-proxy
	// deployment posture documented in docs/SECURITY.md. A future refactor that
	// reinstates the always-socketPath default would silently break proxy
	// deployments and only surface at deploy time, so pin both branches.
	//
	// We have to do real `new DockerManager()` instantiation here (no fake-
	// Dockerode swap) because the unit under test is what `new Dockerode(
	// opts)` ends up doing with the options the constructor picks. That's
	// docker-modem behaviour, not DockerManager behaviour, so the FakeDocker
	// shim used by every other test would defeat the assertion.
	//
	// FRAGILITY NOTE: both branches assert on `docker.modem.socketPath`,
	// which is a docker-modem private field — not part of dockerode's
	// public surface. A future docker-modem version that renames or
	// lazily-initialises that field would break these tests with no
	// behavioural change in DockerManager. If they fail after a `npm
	// update` of dockerode/docker-modem, look for the field rename in
	// node_modules/docker-modem/lib/modem.js BEFORE assuming
	// DockerManager regressed. The tradeoff is intentional: the only
	// equivalent we could observe through dockerode's public API would
	// involve actually opening a connection, which would either need a
	// real Docker daemon or a TCP fixture per test — both heavier and
	// slower than this targeted private-field read.
	//
	// process.env.DOCKER_HOST is process-global state, so save and restore
	// it around each case. A leak into other suites in the same vitest
	// run could change the implicit constructor branch the harness exercises
	// (see makeDocker comment) and produce confusing failures elsewhere.

	let savedDockerHost: string | undefined;
	beforeEach(() => {
		savedDockerHost = process.env.DOCKER_HOST;
	});
	afterEach(() => {
		if (savedDockerHost === undefined) {
			delete process.env.DOCKER_HOST;
		} else {
			process.env.DOCKER_HOST = savedDockerHost;
		}
	});

	it("falls back to /var/run/docker.sock when DOCKER_HOST is unset", () => {
		// Explicit delete rather than 'if undefined skip' — a CI runner that
		// happens to have DOCKER_HOST inherited from the shell would silently
		// flip this case into the wrong branch and pass for the wrong reason.
		delete process.env.DOCKER_HOST;
		const dm = new DockerManager(makeFakeSessions());
		// docker-modem exposes the resolved transport on .modem; the field is
		// untyped on dockerode's side so we cast.
		const modem = (dm as unknown as { docker: { modem: { socketPath?: string } } }).docker.modem;
		expect(modem.socketPath).toBe("/var/run/docker.sock");
	});

	it("forwards no socketPath to dockerode when DOCKER_HOST is set (proxy posture)", () => {
		// Use a syntactically valid URL so docker-modem's parser is happy.
		// We never actually open a connection — DockerManager doesn't
		// exercise the client at construction time, so just instantiating
		// is enough to inspect what options ended up on the modem.
		process.env.DOCKER_HOST = "tcp://docker-socket-proxy:2375";
		const dm = new DockerManager(makeFakeSessions());
		const modem = (dm as unknown as { docker: { modem: { socketPath?: string } } }).docker.modem;
		// The proxy overlay in docs/SECURITY.md depends on this
		// branch: with socketPath undefined, docker-modem reads
		// DOCKER_HOST and routes to the proxy. If a refactor reinstates a
		// hardcoded socketPath, this assertion fails and CI catches it
		// before deploy.
		expect(modem.socketPath).toBeUndefined();
	});

	it("talks to Docker through the client it is given (index.ts shares one with the browsers)", async () => {
		const start = vi.fn(async () => {});
		const exec = vi.fn(async () => ({ start }));
		const injected = { getContainer: vi.fn(() => ({ exec })) };
		const dm = new DockerManager(makeFakeSessions(), injected as never);
		await dm.execDetached("c-1", ["true"], {});
		expect(injected.getContainer).toHaveBeenCalledWith("c-1");
		expect(start).toHaveBeenCalledWith({ Detach: true });
	});
});

// ── sanitiseUploadName ──────────────────────────────────────────────────────
// Security-sensitive: the result is concatenated into a host filesystem path
// AND pasted directly into the user's terminal, so it has to (a) prevent any
// path-traversal segment from being written outside <uploads>/ and (b) keep
// the resulting filename safe to surface as a shell argument. Tests cover
// the categories the bot called out: normal pass-through, path-separator
// stripping, full-strip fallback, length cap with extension preservation,
// and Unicode-only names.

describe("sanitiseUploadName", () => {
	it("preserves a normal filename verbatim", () => {
		expect(sanitiseUploadName("screenshot.png")).toBe("screenshot.png");
		expect(sanitiseUploadName("notes-2026_04_26.txt")).toBe("notes-2026_04_26.txt");
	});

	it("strips path separators and traversal segments", () => {
		// Two layered defences: path.basename strips POSIX `/`-separated
		// segments (covers cases 1, 2, 4 below); for backslash-only paths
		// on Linux — where `\` is NOT a path separator — basename leaves
		// the whole string intact and the `[^A-Za-z0-9._-]+` regex
		// collapses each `\` run to `_`, then the leading-underscore
		// strip removes them (case 3). Either way, no "../" escapes.
		expect(sanitiseUploadName("../../etc/passwd")).toBe("passwd");
		expect(sanitiseUploadName("/absolute/path/file.png")).toBe("file.png");
		expect(sanitiseUploadName("..\\..\\windows\\sys.ini")).toBe("windows_sys.ini");
		expect(sanitiseUploadName("./hidden.png")).toBe("hidden.png");
	});

	it("collapses spaces and shell metachars to underscore", () => {
		// The result is pasted into the terminal; spaces would unquote the
		// path, dollar signs would expand, and so on. The regex restricts
		// to [A-Za-z0-9._-] so all of those become _.
		expect(sanitiseUploadName("my file (1).png")).toBe("my_file_1_.png");
		expect(sanitiseUploadName("$(whoami).png")).toBe("whoami_.png");
		// No path separator here — the basename pass would otherwise eat
		// the dangerous prefix and leave us asserting against ".txt".
		expect(sanitiseUploadName("a; rm -rf .txt")).toBe("a_rm_-rf_.txt");
	});

	it("falls back to 'file' when sanitisation strips everything", () => {
		// All-dots, leading-strip, and Unicode-only names all collapse to
		// empty after the basename + restrict + leading-strip pipeline.
		expect(sanitiseUploadName("")).toBe("file");
		expect(sanitiseUploadName("...")).toBe("file");
		expect(sanitiseUploadName("___")).toBe("file");
		expect(sanitiseUploadName("---")).toBe("file");
		expect(sanitiseUploadName("中文")).toBe("file");
		expect(sanitiseUploadName("📎")).toBe("file");
	});

	it("strips leading dashes so the result can't start with a flag-like char", () => {
		// Defends a hypothetical future caller that passes safeBase as a
		// bare subprocess argument. Today the path is always absolute so
		// "-rf.sh" wouldn't collide with anything, but an evolving call
		// site might lose that invariant.
		expect(sanitiseUploadName("-rf.sh")).toBe("rf.sh");
		expect(sanitiseUploadName("--help.txt")).toBe("help.txt");
		// Mid-string dashes are kept; only leading ones are stripped.
		expect(sanitiseUploadName("data-2026-04-27.csv")).toBe("data-2026-04-27.csv");
	});

	it("preserves a short extension when truncating long names", () => {
		// 100-char stem + ".png" → MAX_LEN=80 enforced, ext kept.
		const stem = "a".repeat(100);
		const out = sanitiseUploadName(`${stem}.png`);
		expect(out.length).toBe(80);
		expect(out.endsWith(".png")).toBe(true);
	});

	it("caps a pathological extension so it can't blow past MAX_LEN", () => {
		// Hostile name: ".aaa..." with a 200-char extension. Extension cap
		// is 16 chars, so the trimmed stem still fits inside MAX_LEN=80.
		const out = sanitiseUploadName(`name.${"x".repeat(200)}`);
		expect(out.length).toBeLessThanOrEqual(80);
		expect(out.startsWith("name.")).toBe(true);
	});

	it("handles names that are nothing but an extension", () => {
		// `lastIndexOf(".") >= cleaned.length - 1` means extension-only names
		// shouldn't try to "preserve the extension" — they fall through to
		// the simple slice path.
		expect(sanitiseUploadName(".gitignore")).toBe("gitignore"); // leading dot stripped
	});
});

// ── sanitiseHostname ────────────────────────────────────────────────────────
// RFC 1123 says a hostname label can't start or end with `-`, max 63 chars.
// Docker enforces this at createContainer; a violation is a 400 the user
// can't recover from without renaming the session. The slice-before-strip
// ordering invariant is what keeps a >63-char name with a dash at index 62
// from sneaking a trailing dash past the regex.
describe("sanitiseHostname", () => {
	const sid = "abcdef1234567890"; // 8-char prefix → "session-abcdef12"

	it("returns a clean name unchanged", () => {
		expect(sanitiseHostname("my-session", sid)).toBe("my-session");
		expect(sanitiseHostname("Project42", sid)).toBe("Project42");
	});

	it("collapses non-alphanumeric chars to dashes", () => {
		expect(sanitiseHostname("my session!", sid)).toBe("my-session");
		expect(sanitiseHostname("foo_bar.baz", sid)).toBe("foo-bar-baz");
	});

	it("strips leading and trailing boundary dashes", () => {
		expect(sanitiseHostname("-foo", sid)).toBe("foo");
		expect(sanitiseHostname("foo-", sid)).toBe("foo");
		expect(sanitiseHostname("-foo-", sid)).toBe("foo");
		expect(sanitiseHostname("---foo---", sid)).toBe("foo");
	});

	it("falls back to a session-prefixed label when the result collapses to empty", () => {
		expect(sanitiseHostname("---", sid)).toBe("session-abcdef12");
		expect(sanitiseHostname("中文", sid)).toBe("session-abcdef12");
		expect(sanitiseHostname("", sid)).toBe("session-abcdef12");
	});

	it("truncates to 63 chars and re-strips trailing dashes left by truncation", () => {
		// 62 'a's + '-' + 'rest' is 67 chars; charset-replace is a no-op,
		// slice(0,63) cuts to "aa…aa-" (62 'a' + '-'), strip trims the
		// trailing dash — Docker would otherwise refuse the hostname.
		const longWithDashAtBoundary = `${"a".repeat(62)}-rest`;
		const out = sanitiseHostname(longWithDashAtBoundary, sid);
		expect(out).toBe("a".repeat(62));
		expect(out.length).toBe(62);
		expect(out.endsWith("-")).toBe(false);
	});

	it("caps length at 63 chars for any input", () => {
		const out = sanitiseHostname("x".repeat(200), sid);
		expect(out.length).toBe(63);
		expect(out).toBe("x".repeat(63));
	});
});

// ── Bootstrap hooks (#185) ─────────────────────────────────────────────────

describe("DockerManager.runPostCreate", () => {
	// PR 185b2b switched runPostCreate to streaming: bytes flow via
	// the optional `onOutput` callback as Docker emits them, and the
	// return value is just `{exitCode}`. Older tests that asserted on
	// a returned `output` string are gone — the buffering moved into
	// `BootstrapBroadcaster` upstream.
	it("runs the cmd via `bash -c`, streams output via onOutput, returns exitCode", async () => {
		const { dm, container } = makeDocker({
			oneShot: (cmd) => {
				if (cmd[0] === "bash" && cmd[1] === "-c") {
					return { stdout: "installed\n", exitCode: 0 };
				}
				return undefined;
			},
		});
		const chunks: string[] = [];
		const result = await dm.runPostCreate("s1", "npm install", (c) => chunks.push(c));
		expect(result.exitCode).toBe(0);
		expect(chunks.join("")).toContain("installed");
		// Cmd shape: bash -c <user-script>. Argv form means tmux/exec
		// gets the script as a single argument, no shell-quoting hazard.
		const exec = mustFind(
			container._execs,
			(e) => e._cmd[0] === "bash" && e._cmd[1] === "-c",
			"bash -c exec for runPostCreate",
		);
		expect(exec._cmd).toEqual(["bash", "-c", "npm install"]);
	});

	it("propagates a non-zero exit code so the runner can hard-fail", async () => {
		const { dm } = makeDocker({
			oneShot: (cmd) => {
				if (cmd[0] === "bash") return { stdout: "boom\n", exitCode: 42 };
				return undefined;
			},
		});
		const chunks: string[] = [];
		const result = await dm.runPostCreate("s1", "false", (c) => chunks.push(c));
		expect(result.exitCode).toBe(42);
		expect(chunks.join("")).toContain("boom");
	});

	it("works without an onOutput callback (streaming is opt-in)", async () => {
		const { dm } = makeDocker({
			oneShot: () => ({ stdout: "ok\n", exitCode: 0 }),
		});
		const result = await dm.runPostCreate("s1", "true");
		expect(result.exitCode).toBe(0);
	});

	// PR #208 round 1: `info.ExitCode === null` is Docker's "haven't
	// recorded the exit yet" state. Falling back to 0 there would let
	// the runner present an indeterminate outcome as success and
	// permanently consume the markBootstrapped gate. Must throw
	// instead so runAsyncBootstrap routes into its catch + fails the
	// session.
	it("throws when docker exec inspect returns null ExitCode (indeterminate is not success)", async () => {
		const { dm } = makeDocker({
			oneShot: () => ({ stdout: "", exitCode: 0 }),
		});
		// Force the inspect call to return null — overrides the
		// harness's default ExitCode: 0.
		const fakeDocker = (dm as unknown as { docker: { getContainer: () => unknown } }).docker;
		const original = fakeDocker.getContainer;
		fakeDocker.getContainer = () => {
			const container = (original as () => { exec: (opts: unknown) => Promise<unknown> }).call(
				fakeDocker,
			);
			const origExec = container.exec;
			container.exec = async (opts: unknown) => {
				const exec = (await origExec.call(container, opts)) as {
					inspect: () => Promise<{ ExitCode: number | null }>;
				};
				exec.inspect = async () => ({ ExitCode: null });
				return exec;
			};
			return container;
		};
		await expect(dm.runPostCreate("s1", "true")).rejects.toThrow(/null ExitCode/);
	});

	// Round-7 review fix: hooks must run from the workspace, not from
	// the image's WORKDIR. Without WorkingDir on the exec, `npm install`
	// would look for package.json in `/home/developer` and silently
	// fail with ENOENT.
	it("pins WorkingDir to the workspace so hooks run alongside the user's project files", async () => {
		const { dm, container } = makeDocker({
			oneShot: () => ({ stdout: "", exitCode: 0 }),
		});
		await dm.runPostCreate("s1", "npm install");
		const exec = mustFind(
			container._execs,
			(e) => e._cmd[0] === "bash" && e._cmd[1] === "-c",
			"bash -c exec for runPostCreate",
		);
		expect(exec._workingDir).toBe("/home/developer/workspace");
	});
});

// Direct unit tests on the combined-demux helper itself, since the
// fake-container harness only emits stdout frames (type 1). Asserting
// here that mixed stdout/stderr buffers — which Docker really does
// produce in production — interleave correctly into a single output
// string.
describe("demuxDockerOutputAll", () => {
	function frame(type: 1 | 2, payload: string): Buffer {
		const data = Buffer.from(payload, "utf-8");
		const header = Buffer.alloc(8);
		header[0] = type;
		header.writeUInt32BE(data.length, 4);
		return Buffer.concat([header, data]);
	}

	it("collects type-1 (stdout) and type-2 (stderr) frames in arrival order", () => {
		const raw = Buffer.concat([
			frame(1, "step1\n"),
			frame(2, "warn: something\n"),
			frame(1, "step2\n"),
			frame(2, "err: boom\n"),
		]);
		const out = demuxDockerOutputAll(raw);
		expect(out).toBe("step1\nwarn: something\nstep2\nerr: boom\n");
	});

	it("ignores unknown frame types (defence against future Docker additions)", () => {
		const raw = Buffer.concat([
			frame(1, "kept\n"),
			// type 3 doesn't exist today; skipping it lets a future
			// Docker frame type appear without polluting the panel.
			Buffer.concat([Buffer.from([3, 0, 0, 0, 0, 0, 0, 5]), Buffer.from("xxxxx")]),
			frame(2, "kept-stderr\n"),
		]);
		expect(demuxDockerOutputAll(raw)).toBe("kept\nkept-stderr\n");
	});

	it("returns empty string for an empty buffer", () => {
		expect(demuxDockerOutputAll(Buffer.alloc(0))).toBe("");
	});
});

describe("DockerManager.runPostStart", () => {
	it("kills any prior `bootstrap` tmux session, then creates a fresh detached one", async () => {
		const calls: string[][] = [];
		const { dm } = makeDocker({
			oneShot: (cmd) => {
				calls.push(cmd);
				return { stdout: "", exitCode: 0 };
			},
		});
		await dm.runPostStart("s1", "code tunnel");
		// Idempotent on re-runs: the kill-session must come first so a
		// stale daemon from the previous start can't race the new one.
		expect(calls[0]).toEqual(["tmux", "kill-session", "-t", "bootstrap"]);
		// new-session -d creates the daemon detached; -c pins cwd to the
		// workspace so the hook runs from the same place a freshly-
		// attached terminal would.
		expect(calls[1]).toEqual([
			"tmux",
			"new-session",
			"-d",
			"-s",
			"bootstrap",
			"-c",
			"/home/developer/workspace",
			"bash",
			"-c",
			"code tunnel",
		]);
	});

	it("treats a non-zero kill-session as expected (first start has no session to kill)", async () => {
		// First-start path: kill-session returns 1 ("no such session")
		// which is the COMMON case, not an error. Wrapped in .catch in
		// runPostStart so it never propagates. The new-session call
		// must still run.
		const calls: string[][] = [];
		const { dm } = makeDocker({
			oneShot: (cmd) => {
				calls.push(cmd);
				if (cmd.includes("kill-session")) return { stdout: "", exitCode: 1 };
				return { stdout: "", exitCode: 0 };
			},
		});
		await dm.runPostStart("s1", "echo started");
		expect(calls.length).toBe(2);
		expect(calls[1]?.[1]).toBe("new-session");
	});

	it("logs a warning but does not throw if the new-session itself fails", async () => {
		const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
		const { dm } = makeDocker({
			oneShot: (cmd) => {
				if (cmd[1] === "new-session") return { stdout: "boom", exitCode: 99 };
				return { stdout: "", exitCode: 0 };
			},
		});
		await expect(dm.runPostStart("s1", "broken")).resolves.toBeUndefined();
		expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("postStart launch failed"));
		warnSpy.mockRestore();
	});
});

// #309: clearPortMappings must run on kill() even when the session row's
// container_id is already null (a prior partial teardown / reconcile race).
// Gating it on a live container_id leaked sessions_port_mappings rows until
// the next reconcile.
describe("DockerManager.kill port-mapping cleanup (#309)", () => {
	it("clears port mappings even when container_id is already null", async () => {
		const { dm, container } = makeDocker({ sessions: makeFakeSessions(null) });
		// With no container_id, kill() looks the session's container up by
		// its deterministic name (P1-C); Docker knows none here.
		(container as unknown as { inspect: unknown }).inspect = vi.fn(async () => {
			const e = new Error("(HTTP code 404) no such container") as Error & { statusCode: number };
			e.statusCode = 404;
			throw e;
		});
		dbStubs.dbQuery.mockClear();
		await dm.kill("s1");
		// clearPortMappings issues a DELETE on sessions_port_mappings bound
		// to the session id — it must fire despite the null container.
		const del = dbStubs.dbQuery.mock.calls.find((c) =>
			/DELETE FROM sessions_port_mappings/.test(c[0] as string),
		);
		expect(del).toBeDefined();
		expect(del![1]).toEqual(["s1"]);
	});

	it("clears port mappings even when the session row is absent (get returns undefined)", async () => {
		// The other branch the fix closes: reconcile already dropped the
		// row, so `sessions.get()` resolves undefined and `meta?.containerId`
		// is false. The clear must still fire.
		const sessions = makeFakeSessions();
		(sessions.get as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
		const { dm } = makeDocker({ sessions });
		dbStubs.dbQuery.mockClear();
		await dm.kill("s1");
		const del = dbStubs.dbQuery.mock.calls.find((c) =>
			/DELETE FROM sessions_port_mappings/.test(c[0] as string),
		);
		expect(del).toBeDefined();
		expect(del![1]).toEqual(["s1"]);
	});
});

// ── Cancellable exec: newProcessGroup + killExecProcessGroup (#F3) ──────────

describe("DockerManager.streamExec newProcessGroup", () => {
	const sentinelLine = (pgid: number) => `${PGID_SENTINEL} ${pgid}\n`;

	it("wraps the command in setsid + the pgid wrapper, preserving argv verbatim", async () => {
		const { dm, container } = makeDocker({
			oneShot: (cmd) =>
				cmd[0] === "setsid"
					? { stdout: `${sentinelLine(4242)}real output\n`, exitCode: 0 }
					: undefined,
		});
		const chunks: string[] = [];
		const pgids: number[] = [];
		const result = await dm.streamExec(
			"s1",
			{ cmd: ["sleep", "100"], newProcessGroup: true, onProcessGroup: (p) => pgids.push(p) },
			(c) => chunks.push(c),
		);
		expect(result.exitCode).toBe(0);
		const exec = mustFind(container._execs, (e) => e._cmd[0] === "setsid", "setsid-wrapped exec");
		// Argv rides through positional params — any change to this shape
		// risks reintroducing shell interpolation of caller input.
		expect(exec._cmd).toEqual([
			"setsid",
			// -w: without it a forked setsid parent exits 0 immediately and
			// Docker records THAT as the exec's ExitCode — every
			// newProcessGroup exec would report success regardless of the
			// command's real status.
			"-w",
			"bash",
			"-c",
			PGID_WRAPPER_SCRIPT,
			"st-exec",
			"sleep",
			"100",
		]);
		expect(pgids).toEqual([4242]);
		// The sentinel line is consumed, not forwarded.
		expect(chunks.join("")).toBe("real output\n");
	});

	it("reports the pgid when the sentinel is split across stdout frames", async () => {
		const line = sentinelLine(77);
		const { dm } = makeDocker({
			oneShot: (cmd) =>
				cmd[0] === "setsid"
					? {
							frames: [
								{ type: 1, data: line.slice(0, 5) },
								{ type: 1, data: `${line.slice(5)}hel` },
								{ type: 1, data: "lo\n" },
							],
							exitCode: 0,
						}
					: undefined,
		});
		const chunks: string[] = [];
		const pgids: number[] = [];
		await dm.streamExec(
			"s1",
			{ cmd: ["true"], newProcessGroup: true, onProcessGroup: (p) => pgids.push(p) },
			(c) => chunks.push(c),
		);
		expect(pgids).toEqual([77]);
		expect(chunks.join("")).toBe("hello\n");
	});

	it("passes stderr through while stdout is still awaiting the sentinel", async () => {
		const { dm } = makeDocker({
			oneShot: (cmd) =>
				cmd[0] === "setsid"
					? {
							frames: [
								{ type: 2, data: "early warning\n" },
								{ type: 1, data: `${sentinelLine(9)}out\n` },
							],
							exitCode: 0,
						}
					: undefined,
		});
		const chunks: string[] = [];
		const pgids: number[] = [];
		await dm.streamExec(
			"s1",
			{ cmd: ["true"], newProcessGroup: true, onProcessGroup: (p) => pgids.push(p) },
			(c) => chunks.push(c),
		);
		expect(pgids).toEqual([9]);
		expect(chunks.join("")).toBe("early warning\nout\n");
	});

	it("fail-open: a non-sentinel first line is forwarded instead of eaten", async () => {
		const { dm } = makeDocker({
			oneShot: (cmd) =>
				cmd[0] === "setsid" ? { stdout: "plain\nmore\n", exitCode: 0 } : undefined,
		});
		const chunks: string[] = [];
		const pgids: number[] = [];
		await dm.streamExec(
			"s1",
			{ cmd: ["true"], newProcessGroup: true, onProcessGroup: (p) => pgids.push(p) },
			(c) => chunks.push(c),
		);
		expect(pgids).toEqual([]);
		expect(chunks.join("")).toBe("plain\nmore\n");
	});

	it("flushes a buffered unterminated first line when the stream ends", async () => {
		const { dm } = makeDocker({
			oneShot: (cmd) => (cmd[0] === "setsid" ? { stdout: "no newline", exitCode: 0 } : undefined),
		});
		const chunks: string[] = [];
		await dm.streamExec("s1", { cmd: ["true"], newProcessGroup: true }, (c) => chunks.push(c));
		expect(chunks.join("")).toBe("no newline");
	});

	it("does not filter anything when newProcessGroup is unset", async () => {
		const text = `${PGID_SENTINEL} 123\nnot a wrapper\n`;
		const { dm } = makeDocker({
			oneShot: (cmd) => (cmd[0] === "echo" ? { stdout: text, exitCode: 0 } : undefined),
		});
		const chunks: string[] = [];
		await dm.streamExec("s1", { cmd: ["echo"] }, (c) => chunks.push(c));
		expect(chunks.join("")).toBe(text);
	});

	// Shape pin, same convention as AGENT_SEED_SCRIPT: a future edit must
	// not drop the no-fork `exec "$@"` (the reported pgid would stop being
	// the command's own) or the sentinel prefix the stream filter matches.
	it("wrapper script shape is pinned", () => {
		expect(PGID_WRAPPER_SCRIPT).toBe(`printf '${PGID_SENTINEL} %d\\n' "$$"; exec "$@"`);
	});
});

describe("DockerManager.killExecProcessGroup", () => {
	function makeKillDocker(outcome: string) {
		return makeDocker({
			oneShot: (cmd) =>
				cmd[0] === "bash" && cmd[2] === KILL_PROCESS_GROUP_SCRIPT
					? { stdout: `${outcome}\n`, exitCode: 0 }
					: undefined,
		});
	}

	it("runs the kill script with pgid and poll count as positional args", async () => {
		const { dm, container } = makeKillDocker("terminated");
		const outcome = await dm.killExecProcessGroup("s1", 4242, 5000);
		expect(outcome).toBe("terminated");
		const exec = mustFind(
			container._execs,
			(e) => e._cmd[2] === KILL_PROCESS_GROUP_SCRIPT,
			"kill-script exec",
		);
		// graceMs 5000 / 200ms poll interval → 25 polls.
		expect(exec._cmd).toEqual([
			"bash",
			"-c",
			KILL_PROCESS_GROUP_SCRIPT,
			"st-kill-pg",
			"4242",
			"25",
		]);
	});

	it("resolves (not throws) when the group already exited — tolerant no-op", async () => {
		const { dm } = makeKillDocker("already-exited");
		await expect(dm.killExecProcessGroup("s1", 4242)).resolves.toBe("already-exited");
	});

	it("reports killed when the grace expired", async () => {
		const { dm } = makeKillDocker("killed");
		await expect(dm.killExecProcessGroup("s1", 4242, 0)).resolves.toBe("killed");
	});

	it("rejects a pgid below 2 or non-integer before any docker call", async () => {
		const { dm, container } = makeKillDocker("terminated");
		// pgid 1 would become `kill -- -1` (signal everything) — PID 1 is
		// the same UID and would die, taking the container with it.
		for (const bad of [1, 0, -5, 3.5, Number.NaN]) {
			await expect(dm.killExecProcessGroup("s1", bad)).rejects.toThrow(/invalid pgid/);
		}
		expect(
			(container.exec as ReturnType<typeof vi.fn>).mock.calls.filter(
				([opts]) => (opts as { Cmd: string[] }).Cmd[2] === KILL_PROCESS_GROUP_SCRIPT,
			),
		).toHaveLength(0);
	});

	it("rejects a negative or non-finite grace", async () => {
		const { dm } = makeKillDocker("terminated");
		await expect(dm.killExecProcessGroup("s1", 42, -1)).rejects.toThrow(/invalid graceMs/);
		await expect(dm.killExecProcessGroup("s1", 42, Number.NaN)).rejects.toThrow(/invalid graceMs/);
	});

	it("throws on an unexpected outcome token instead of guessing", async () => {
		const { dm } = makeKillDocker("bash: kill: garbage");
		await expect(dm.killExecProcessGroup("s1", 42)).rejects.toThrow(/unexpected outcome/);
	});

	// Shape pin: TERM-first with the bash BUILTIN (procps' /bin/kill is not
	// in the image), `--` before the negative pgid so it can't parse as a
	// flag, KILL only after the grace.
	it("kill script shape is pinned", () => {
		expect(KILL_PROCESS_GROUP_SCRIPT).toContain('kill -TERM -- "-$pgid"');
		expect(KILL_PROCESS_GROUP_SCRIPT).toContain('kill -KILL -- "-$pgid"');
		expect(KILL_PROCESS_GROUP_SCRIPT).toContain("sleep 0.2");
		expect(KILL_PROCESS_GROUP_SCRIPT).toContain("echo already-exited");
		expect(KILL_PROCESS_GROUP_SCRIPT).toContain("echo terminated");
		expect(KILL_PROCESS_GROUP_SCRIPT).toContain("echo killed");
	});

	// Liveness must come from /proc with zombies filtered, and NEVER from
	// `kill -0`: dead group members reparent to PID 1 (`tail -f`, which
	// doesn't reap) and linger as zombies that still satisfy kill -0 AND
	// kill -TERM — the smoke test caught that version burning the full
	// grace on a dead group ("killed") and never returning
	// "already-exited" on re-kill. The parse must strip through the last
	// ") " because /proc/<pid>/stat's comm field can contain spaces.
	it("kill script probes /proc non-zombie members, not kill -0", () => {
		expect(KILL_PROCESS_GROUP_SCRIPT).not.toContain("kill -0");
		expect(KILL_PROCESS_GROUP_SCRIPT).toContain("/proc/[0-9]*/stat");
		expect(KILL_PROCESS_GROUP_SCRIPT).toContain(`"\${rest##*) }"`);
		// Field indices matter, not just the mechanism: after the last-")"
		// strip, state is field 1 and pgrp is field 3. A refactor reading
		// pgrp from $4 or state from $2 would make alive() constant-true
		// or constant-false with every other pin still passing.
		expect(KILL_PROCESS_GROUP_SCRIPT).toContain(`[ "\${3:-}" = "$pgid" ]`);
		expect(KILL_PROCESS_GROUP_SCRIPT).toContain(`[ "\${1:-}" != "Z" ]`);
		// The already-exited gate must run BEFORE the TERM is sent — a
		// TERM-first shape can't detect "already exited" at all, since
		// signalling a zombie group succeeds.
		expect(KILL_PROCESS_GROUP_SCRIPT.indexOf("echo already-exited")).toBeLessThan(
			KILL_PROCESS_GROUP_SCRIPT.indexOf("kill -TERM"),
		);
	});
});

// ── Runtime readiness (#393) ────────────────────────────────────────────────

describe("isRuntimeReady (#393)", () => {
	it("reports false while the sentinel is absent, true once present, then answers from cache", async () => {
		let sentinelPresent = false;
		const { dm, container } = makeDocker({
			oneShot: (cmd) =>
				cmd[0] === "test" && cmd[1] === "-f" && cmd[2] === RUNTIME_READY_SENTINEL
					? { stdout: "", exitCode: sentinelPresent ? 0 : 1 }
					: undefined,
		});
		expect(await dm.isRuntimeReady("s1")).toBe(false);
		// Negative results are not cached — the next probe sees the flip.
		sentinelPresent = true;
		expect(await dm.isRuntimeReady("s1")).toBe(true);
		// Positive result IS cached: no further exec fires.
		const execsAfterFlip = container._execs.length;
		expect(await dm.isRuntimeReady("s1")).toBe(true);
		expect(container._execs.length).toBe(execsAfterFlip);
	});

	it("skips its own getOrThrow when the caller passes prefetched meta (PR #399 SHOULD-FIX)", async () => {
		const sessions = makeFakeSessions();
		const { dm } = makeDocker({
			sessions,
			oneShot: (cmd) => (cmd[0] === "test" ? { stdout: "", exitCode: 0 } : undefined),
		});
		const prefetched = { containerId: "container-123", status: "running" as const };
		await dm.isRuntimeReady("s1", prefetched);
		// Exactly one database read: execOneShot's own (pre-existing). Without
		// prefetched meta this would be two.
		expect(sessions.getOrThrow).toHaveBeenCalledTimes(1);
		// Cached positive: zero further reads.
		await dm.isRuntimeReady("s1", prefetched);
		expect(sessions.getOrThrow).toHaveBeenCalledTimes(1);
	});

	// #1526: `ExitCode ?? 0` turned "Docker has not recorded the exit yet"
	// into success, and isRuntimeReady caches success for the container's life.
	it("an exit code Docker has not recorded is not success: false, and not cached", async () => {
		let exitCode: number | null = null;
		const { dm } = makeDocker({
			oneShot: (cmd) => (cmd[0] === "test" ? { stdout: "", exitCode } : undefined),
		});
		expect(await dm.isRuntimeReady("s1")).toBe(false);
		exitCode = 1;
		expect(await dm.isRuntimeReady("s1")).toBe(false);
	});

	// #1526: with no bound, a one-shot that never ends (a wedged tmux, a
	// daemon that stops answering mid-stream) hung its caller forever.
	it("a probe that never ends gives up after the one-shot bound: false, not a hang", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			const { dm, container } = makeDocker({
				oneShot: (cmd) =>
					cmd[0] === "test" ? { stdout: "", exitCode: 0, gate: new Promise(() => {}) } : undefined,
			});
			const ready = dm.isRuntimeReady("s1");
			await vi.advanceTimersByTimeAsync(15_000);
			expect(await ready).toBe(false);
			expect(container._streams[0]?.destroyed).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});

	it("returns false without probing when the session has no container id", async () => {
		const { dm, container } = makeDocker({ sessions: makeFakeSessions(null) });
		expect(await dm.isRuntimeReady("s1")).toBe(false);
		expect(container._execs.length).toBe(0);
	});

	it("returns false without probing when the session is not running", async () => {
		const meta = {
			sessionId: "s1",
			userId: "u1",
			name: "test",
			status: "stopped" as const,
			containerId: "container-123",
			containerName: "st-test",
			cols: 80,
			rows: 24,
			envVars: {},
			createdAt: new Date(),
			lastConnectedAt: null,
		};
		const sessions = { getOrThrow: vi.fn(async () => meta) } as unknown as SessionManager;
		const { dm, container } = makeDocker({ sessions });
		expect(await dm.isRuntimeReady("s1")).toBe(false);
		expect(container._execs.length).toBe(0);
	});
});

// ── Bell detection for Web Push (#355) ──────────────────────────────────────

describe("DockerManager.hasLiveListeners (#355)", () => {
	it("is false with no shared exec, true once a session key is present", () => {
		const { dm } = makeDocker();
		expect(dm.hasLiveListeners("sess-1")).toBe(false);
		// Poke the private `shared` map the way an attach would key it
		// (targetKey = `${sessionId}:${tabId}`).
		const shared = (dm as unknown as { shared: Map<string, unknown> }).shared;
		shared.set("sess-1:tab-a", Promise.resolve({}));
		expect(dm.hasLiveListeners("sess-1")).toBe(true);
		// A different session's key must not match (prefix is `sess-1:`).
		expect(dm.hasLiveListeners("sess-2")).toBe(false);
	});
});

describe("DockerManager.readSessionBellFlag (#355)", () => {
	it("returns true when any window's bell flag is 1", async () => {
		const { dm } = makeDocker({
			oneShot: (cmd) =>
				cmd[0] === "tmux" && cmd[1] === "list-windows"
					? { stdout: "0\n1\n0\n", exitCode: 0 }
					: undefined,
		});
		expect(await dm.readSessionBellFlag("s1")).toBe(true);
	});

	it("returns false when no window has a pending bell", async () => {
		const { dm } = makeDocker({
			oneShot: (cmd) =>
				cmd[0] === "tmux" && cmd[1] === "list-windows"
					? { stdout: "0\n0\n", exitCode: 0 }
					: undefined,
		});
		expect(await dm.readSessionBellFlag("s1")).toBe(false);
	});

	it("returns false when tmux exits non-zero (no server / session gone)", async () => {
		const { dm } = makeDocker({
			oneShot: (cmd) =>
				cmd[0] === "tmux" && cmd[1] === "list-windows"
					? { stdout: "no server running on ...", exitCode: 1 }
					: undefined,
		});
		expect(await dm.readSessionBellFlag("s1")).toBe(false);
	});

	it("queries with -a and #{window_bell_flag}", async () => {
		const { dm, container } = makeDocker({
			oneShot: () => ({ stdout: "0\n", exitCode: 0 }),
		});
		await dm.readSessionBellFlag("s1");
		const cmd = container._execs.at(-1)!._cmd;
		expect(cmd).toEqual(["tmux", "list-windows", "-a", "-F", "#{window_bell_flag}"]);
	});
});

// ── #444 — the tmux client inside the container ends with the last listener ──
describe("DockerManager #444 tmux client release", () => {
	const sentinel = (pid: string) => `${TMUX_CLIENT_SENTINEL} ${pid}\r\n`;
	const clientScriptCalls = (container: FakeContainer): string[][] =>
		(container.exec as unknown as { mock: { calls: Array<[{ Cmd: string[] }]> } }).mock.calls
			.map(([o]) => o.Cmd)
			.filter((c) => c[0] === "bash" && c[2] === TMUX_CLIENTS_SCRIPT);

	it("attaches through the pid-reporting wrapper and strips the sentinel line even when split across chunks", async () => {
		const { dm, container } = makeDocker();
		const out: string[] = [];
		await attachAndFlush(dm, "s1", "a1", 80, 24, (d) => out.push(d), "tab-test");
		const attach = mustFind(container._execs, isAttachExec, "attach exec");
		expect(attach._cmd).toEqual(["bash", "-c", TMUX_ATTACH_SCRIPT, "st-attach", "tab-test"]);

		attach._stream.write("__ST_TMUX");
		await tick();
		attach._stream.write("_CLIENT__ 42");
		await tick();
		expect(out).toEqual([]); // still a prefix of the sentinel: held back
		attach._stream.write("42\r\nhel");
		await tick();
		attach._stream.write("lo");
		await tick();
		expect(out.join("")).toBe("hello");

		// Our pid is known: exactly one sweep of the tab's OTHER clients.
		expect(clientScriptCalls(container)).toEqual([
			["bash", "-c", TMUX_CLIENTS_SCRIPT, "st-tmux-clients", "tab-test", "sweep", "4242"],
		]);
	});

	it("holds input until the sentinel is read, then writes it in order (#400)", async () => {
		const { dm, container } = makeDocker();
		await attachAndFlush(dm, "s1", "a1", 80, 24, () => {}, "tab-test");
		const attach = mustFind(container._execs, isAttachExec, "attach exec");
		const write = vi.spyOn(attach._stream, "write");
		dm.write("a1", "ls");
		dm.write("a1", "\r");
		await tick();
		// Not yet: the wrapper, not tmux, would read it (echo, or lost on raw mode).
		expect(write.mock.calls.map(([d]) => String(d))).toEqual([]);
		attach._stream.write(sentinel("4242"));
		await tick();
		dm.write("a1", "x");
		await tick();
		expect(write.mock.calls.map(([d]) => String(d))).toEqual([sentinel("4242"), "ls", "\r", "x"]);
	});

	it("writes held input once the stream shows it carries no sentinel (#400)", async () => {
		const { dm, container } = makeDocker();
		await attachAndFlush(dm, "s1", "a1", 80, 24, () => {}, "tab-test");
		const attach = mustFind(container._execs, isAttachExec, "attach exec");
		const write = vi.spyOn(attach._stream, "write");
		dm.write("a1", "ls\r");
		await tick();
		attach._stream.write("no sentinel here");
		await tick();
		expect(write.mock.calls.map(([d]) => String(d))).toEqual(["no sentinel here", "ls\r"]);
	});

	it("forwards output untouched when no sentinel arrives (no freeze, no sweep)", async () => {
		const { dm, container } = makeDocker();
		const out: string[] = [];
		await attachAndFlush(dm, "s1", "a1", 80, 24, (d) => out.push(d), "tab-test");
		const attach = mustFind(container._execs, isAttachExec, "attach exec");
		attach._stream.write("_"); // a prefix of the sentinel…
		await tick();
		expect(out).toEqual([]);
		attach._stream.write("_x diverges here\r\n"); // …until it isn't
		await tick();
		expect(out.join("")).toBe("__x diverges here\r\n");
		attach._stream.write("more");
		await tick();
		expect(out.join("")).toBe("__x diverges here\r\nmore");
		expect(clientScriptCalls(container)).toEqual([]);
	});

	it("ignores an unusable sentinel pid (1, non-numeric) and keeps forwarding", async () => {
		const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
		const { dm, container } = makeDocker();
		const out: string[] = [];
		await attachAndFlush(dm, "s1", "a1", 80, 24, (d) => out.push(d), "tab-test");
		const attach = mustFind(container._execs, isAttachExec, "attach exec");
		attach._stream.write(`${sentinel("1")}after`);
		await tick();
		expect(out.join("")).toBe("after");
		expect(clientScriptCalls(container)).toEqual([]);
		expect(warn).toHaveBeenCalledWith(expect.stringContaining("unparseable tmux client pid"));
		warn.mockRestore();
	});

	it("releases the client only when the LAST listener leaves — observers and other tabs share it", async () => {
		const { dm, container } = makeDocker();
		await attachAndFlush(dm, "s1", "a1", 80, 24, () => undefined, "tab-test");
		const attach = mustFind(container._execs, isAttachExec, "attach exec");
		attach._stream.write(sentinel("4242"));
		await tick();
		// A second browser tab and a read-only observer join the same exec.
		await attachAndFlush(dm, "s1", "a2", 100, 30, () => undefined, "tab-test");
		await dm.attach("s1", "obs", 60, 20, () => undefined, "tab-test", true);
		expect(countAttachExecs(container)).toBe(1);

		const releases = () => clientScriptCalls(container).filter((c) => c[5] === "release");
		dm.detach("a1");
		await tick();
		await tick();
		expect(releases()).toEqual([]);
		expect(attach._stream.destroyed).toBe(false);
		dm.detach("obs");
		await tick();
		await tick();
		expect(releases()).toEqual([]);

		dm.detach("a2");
		await tick();
		await tick();
		expect(attach._stream.destroyed).toBe(true);
		expect(releases()).toEqual([
			["bash", "-c", TMUX_CLIENTS_SCRIPT, "st-tmux-clients", "tab-test", "release", "4242"],
		]);
	});

	it("warns and releases nothing when the pid never became known", async () => {
		const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
		const { dm, container } = makeDocker();
		await attachAndFlush(dm, "s1", "a1", 80, 24, () => undefined, "tab-test");
		dm.detach("a1");
		await tick();
		await tick();
		expect(clientScriptCalls(container)).toEqual([]);
		expect(warn).toHaveBeenCalledWith(expect.stringContaining("no known pid"));
		warn.mockRestore();
	});

	it("a stream that dies from the container side leaves its client to the next spawn's sweep", async () => {
		const { dm, container } = makeDocker();
		await attachAndFlush(dm, "s1", "a1", 80, 24, () => undefined, "tab-test");
		const first = mustFind(container._execs, isAttachExec, "attach exec");
		first._stream.write(sentinel("100"));
		await tick();
		// Docker hiccup: the hijacked stream closes while a1 is still listening.
		first._stream.destroy();
		await tick();
		await tick();
		const shared = (dm as unknown as { shared: Map<string, unknown> }).shared;
		expect(shared.has("s1:tab-test")).toBe(false);
		// No release was possible (nothing to tear down on our side)…
		expect(clientScriptCalls(container).filter((c) => c[5] === "release")).toEqual([]);

		// …so the next attach respawns, learns its own pid and sweeps the tab,
		// which is where pid 100 (still attached inside the container) goes.
		await attachAndFlush(dm, "s1", "a2", 80, 24, () => undefined, "tab-test");
		const execs = container._execs.filter(isAttachExec);
		expect(execs).toHaveLength(2);
		execs[1]!._stream.write(sentinel("200"));
		await tick();
		expect(clientScriptCalls(container).filter((c) => c[5] === "sweep")).toEqual([
			["bash", "-c", TMUX_CLIENTS_SCRIPT, "st-tmux-clients", "tab-test", "sweep", "100"],
			["bash", "-c", TMUX_CLIENTS_SCRIPT, "st-tmux-clients", "tab-test", "sweep", "200"],
		]);
	});

	it("pins the wrapper and the release script shapes the session-image smoke test runs", () => {
		expect(TMUX_ATTACH_SCRIPT).toBe(
			`printf '${TMUX_CLIENT_SENTINEL} %d\\n' "$$"; exec tmux new-session -A -s "$1" -c /home/developer/workspace`,
		);
		// Identity: only a process whose argv is exactly ours is ever touched.
		expect(TMUX_CLIENTS_SCRIPT).toContain("/proc/$1/cmdline");
		expect(TMUX_CLIENTS_SCRIPT).toContain(
			"printf 'tmux\\nnew-session\\n-A\\n-s\\n%s\\n-c\\n/home/developer/workspace' \"$tab\"",
		);
		expect(TMUX_CLIENTS_SCRIPT).toContain('"st-attach"$\'\\n\'"$tab") echo wrapper; return ;;');
		// Evidence before action (Work T2): a verified server pid, a successful
		// listing, and the pid in it; otherwise no signal at all.
		expect(TMUX_CLIENTS_SCRIPT).toContain('srv="$(server)" || { echo unverified; exit 0; }');
		expect(TMUX_CLIENTS_SCRIPT).toContain('[ "$pid" = "$srv" ] && { echo not-ours; exit 0; }');
		expect(TMUX_CLIENTS_SCRIPT).toContain('list="$(clients)" || { echo unverified; exit 0; }');
		expect(TMUX_CLIENTS_SCRIPT).toContain('[ -n "$t" ] || { echo not-listed; exit 0; }');
		expect(TMUX_CLIENTS_SCRIPT).toContain('tmux detach-client -t "$t"');
		// The one kill: the wrapper stage, which no tmux process can be.
		expect(TMUX_CLIENTS_SCRIPT.match(/kill -TERM/g)).toHaveLength(1);
		expect(TMUX_CLIENTS_SCRIPT).not.toContain("kill-server");
		expect(TMUX_CLIENTS_SCRIPT).not.toContain("kill-session");
		// Fence (Work T1): only clients that started strictly before our own.
		expect(TMUX_CLIENTS_SCRIPT).toContain('[ "$s" -lt "$own" ] || continue');
		expect(TMUX_CLIENTS_SCRIPT).toContain('*) echo "swept 0 stale"; exit 0 ;;');
		expect(TMUX_CLIENTS_SCRIPT).toContain('[ "$p" = "$pid" ] && continue');
		expect(TMUX_CLIENTS_SCRIPT).toContain('[ "$p" = "$srv" ] && continue');
	});

	it("Work T1 interleaving: A's sweep parked in Docker, A released, B attached, A's sweep lands — B is untouched", async () => {
		// Barrier: the FIRST sweep one-shot is held until `land()`; everything
		// else answers at once. No timers decide the order below.
		let land!: () => void;
		const gate = new Promise<void>((r) => {
			land = r;
		});
		let parked = false;
		const { dm, container } = makeDocker({
			oneShot: (cmd) => {
				if (cmd[2] === TMUX_CLIENTS_SCRIPT && cmd[5] === "sweep" && !parked) {
					parked = true;
					return { stdout: "swept 0 stale", exitCode: 0, gate };
				}
				return undefined;
			},
		});
		const scriptCalls = () => clientScriptCalls(container).map((c) => `${c[5]} ${c[6]}`);

		// A: sentinel 100 ⇒ its sweep is issued (and parked).
		await attachAndFlush(dm, "s1", "a1", 80, 24, () => undefined, "tab-test");
		const execA = mustFind(container._execs, isAttachExec, "attach exec A");
		execA._stream.write(sentinel("100"));
		await tick();
		expect(scriptCalls()).toEqual(["sweep 100"]);

		// A's last listener leaves ⇒ release 100; the slot is free.
		dm.detach("a1");
		await tick();
		await tick();
		expect(scriptCalls()).toEqual(["sweep 100", "release 100"]);
		expect(execA._stream.destroyed).toBe(true);

		// B: a newer generation on the same tab, pid 200, live and listening.
		const out: string[] = [];
		await attachAndFlush(dm, "s1", "a2", 80, 24, (d) => out.push(d), "tab-test");
		const execs = container._execs.filter(isAttachExec);
		expect(execs).toHaveLength(2);
		const execB = execs[1]!;
		execB._stream.write(`${sentinel("200")}live`);
		await tick();
		expect(out.join("")).toBe("live");
		expect(scriptCalls()).toEqual(["sweep 100", "release 100", "sweep 200"]);

		// A's sweep finally runs in Docker. It carries A's pid (100) as its own
		// — the script fences on it (TMUX_CLIENTS_SCRIPT tests: `swept 0 stale`
		// once 100 is gone, and never a client newer than 100) — and on this
		// side its completion changes nothing about B.
		land();
		await tick();
		await tick();
		await tick();
		expect(scriptCalls()).toEqual(["sweep 100", "release 100", "sweep 200"]);
		expect(execB._stream.destroyed).toBe(false);
		const shared = (dm as unknown as { shared: Map<string, unknown> }).shared;
		expect(shared.has("s1:tab-test")).toBe(true);
		execB._stream.write(" and more");
		await tick();
		expect(out.join("")).toBe("live and more");
		// B's own release still works, with B's pid.
		dm.detach("a2");
		await tick();
		await tick();
		expect(scriptCalls()).toEqual(["sweep 100", "release 100", "sweep 200", "release 200"]);
	});
});
