/**
 * browser/manager.ts — the isolated browsers' lifecycle (#576 phase 1, design
 * final #1240 c.7916568311 §5): open with caps, list, close, sweep, and remove
 * all at boot and at shutdown.
 *
 * Docker is the source of truth: no table. Every browser carries its owner,
 * work, ports and expiry in its labels (spec.ts), and every decision here is
 * re-read from Docker, so a restart loses nothing it needs.
 */

import { randomBytes } from "node:crypto";
import { PassThrough } from "node:stream";
import type Dockerode from "dockerode";
import { isNotFound } from "../dockerErrors.js";
import { demuxDockerOutputAll } from "../dockerManager.js";
import { logger } from "../logger.js";
import {
	BROWSER_IMAGE,
	BROWSER_LABELS,
	BROWSER_NAME_PREFIX,
	type BrowserOwner,
	browserCreateSpec,
	browserName,
	CDP_PORT,
	isBrowserId,
} from "./spec.js";

// ── Configuration ───────────────────────────────────────────────────────

/**
 * How many browsers may live at once, server-wide. The person approved 2 to
 * start (#9639); 4 is the design's ceiling (4 × 1.5 GiB = 6 GiB against the
 * 11.7 GiB minimum free measured, §5). 0 turns the feature off without a code
 * deploy (§9): `open` answers `browser-disabled`.
 */
export const BROWSER_MAX_TOTAL_CEILING = 4;
export function browserMaxTotalFromEnv(raw = process.env.BROWSER_MAX_TOTAL): number {
	if (raw === undefined || raw === "") return 2;
	const n = Number(raw);
	if (Number.isInteger(n) && n >= 0 && n <= BROWSER_MAX_TOTAL_CEILING) return n;
	// A typo must not take the server down, nor turn the cap into something
	// else: the feature stays off until the value is fixed.
	logger.warn(
		`[browser] BROWSER_MAX_TOTAL=${JSON.stringify(raw)} is not an integer 0..${BROWSER_MAX_TOTAL_CEILING}: browsers disabled`,
	);
	return 0;
}

/** How long `open` waits for CDP before giving up (measured ready in ~0.4 s). */
const READY_TIMEOUT_MS = 15_000;
const READY_POLL_MS = 250;
export const BROWSER_SWEEP_INTERVAL_MS = 60_000;

// ── Docker, narrowed ────────────────────────────────────────────────────

export interface BrowserContainer {
	id: string;
	name: string;
	labels: Record<string, string>;
	running: boolean;
}

/** The few Docker operations this module uses — a seam for the tests. */
export interface BrowserDocker {
	imageExists(ref: string): Promise<boolean>;
	/** Create and start; returns the container id. */
	createAndStart(spec: Dockerode.ContainerCreateOptions): Promise<string>;
	/** Every container labelled as a browser, in any state. */
	list(): Promise<BrowserContainer[]>;
	isRunning(id: string): Promise<boolean>;
	/** Does CDP answer on the container's loopback? */
	cdpReady(id: string): Promise<boolean>;
	/** Force-remove; an already-gone container is success. */
	remove(id: string): Promise<void>;
	memoryBytes(id: string): Promise<number | null>;
	/** The container's last log lines (Chromium's stderr): why it did not start. */
	logTail(id: string): Promise<string>;
	/** Runs a fixed command in the container; its exit code and stdout. */
	run(id: string, cmd: string[]): Promise<{ code: number; out: string }>;
}

/**
 * Asks CDP from inside the browser's own container: it has no network, so the
 * backend cannot reach 9222 any other way. The image ships Node.
 */
const CDP_PROBE = [
	"node",
	"-e",
	`fetch("http://127.0.0.1:${CDP_PORT}/json/version").then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))`,
];

export function dockerodeBrowserDocker(docker: Dockerode): BrowserDocker {
	return {
		async imageExists(ref) {
			try {
				await docker.getImage(ref).inspect();
				return true;
			} catch (err) {
				if (isNotFound(err)) return false;
				throw err;
			}
		},
		async createAndStart(spec) {
			const c = await docker.createContainer(spec);
			try {
				await c.start();
			} catch (err) {
				await c.remove({ force: true }).catch(() => undefined);
				throw err;
			}
			return c.id;
		},
		async list() {
			const all = await docker.listContainers({
				all: true,
				filters: { label: [`${BROWSER_LABELS.kind}=1`] },
			});
			// The name prefix too: nothing outside `stb-` is ever touched here.
			return all
				.map((c) => ({
					id: c.Id,
					name: (c.Names[0] ?? "").replace(/^\//, ""),
					labels: c.Labels ?? {},
					running: c.State === "running",
				}))
				.filter((c) => c.name.startsWith(BROWSER_NAME_PREFIX));
		},
		async isRunning(id) {
			try {
				return (await docker.getContainer(id).inspect()).State.Running === true;
			} catch (err) {
				if (isNotFound(err)) return false;
				throw err;
			}
		},
		async cdpReady(id) {
			const exec = await docker.getContainer(id).exec({
				Cmd: CDP_PROBE,
				AttachStdout: true,
				AttachStderr: true,
				Tty: false,
			});
			const stream = await exec.start({ hijack: false, stdin: false });
			await new Promise<void>((resolve, reject) => {
				stream.on("end", resolve);
				stream.on("close", resolve);
				stream.on("error", reject);
				stream.resume();
			});
			return (await exec.inspect()).ExitCode === 0;
		},
		async remove(id) {
			try {
				await docker.getContainer(id).remove({ force: true });
			} catch (err) {
				if (!isNotFound(err)) throw err;
			}
		},
		async run(id, cmd) {
			const exec = await docker.getContainer(id).exec({
				Cmd: cmd,
				AttachStdout: true,
				AttachStderr: true,
				Tty: false,
			});
			const stream = await exec.start({ hijack: false, stdin: false });
			// stdout only (Tty:false frames it): stderr is not the answer.
			const out = new PassThrough();
			const chunks: Buffer[] = [];
			out.on("data", (c: Buffer) => chunks.push(c));
			docker.modem.demuxStream(stream, out, new PassThrough().resume());
			await new Promise<void>((resolve, reject) => {
				stream.on("end", resolve);
				stream.on("close", resolve);
				stream.on("error", reject);
			});
			// What the demuxer wrote may still be in flight through `out`.
			const drained = new Promise<void>((resolve) => out.on("end", resolve));
			out.end();
			await drained;
			return {
				code: (await exec.inspect()).ExitCode ?? -1,
				out: Buffer.concat(chunks).toString("utf8"),
			};
		},
		async logTail(id) {
			const raw = (await docker
				.getContainer(id)
				.logs({ stdout: true, stderr: true, tail: 20, follow: false })) as unknown as Buffer;
			return demuxDockerOutputAll(raw);
		},
		async memoryBytes(id) {
			try {
				const s = (await docker.getContainer(id).stats({ stream: false })) as {
					memory_stats?: { usage?: number };
				};
				return s.memory_stats?.usage ?? null;
			} catch {
				return null;
			}
		},
	};
}

// ── Downloads ───────────────────────────────────────────────────────────

export const PULL_MAX_FILES = 20;
export const PULL_MAX_BYTES = 25 * 1024 * 1024;
export interface PulledFiles {
	files: Array<{ name: string; size: number; data: string }>;
	/** Files left out: over the caps, or not regular files. */
	skipped: number;
}

/**
 * Where downloads land in the browser: Playwright's client sets
 * /tmp/playwright-artifacts-*; Chromium's default (MCP) is ~/Downloads.
 */
const PULL_SCRIPT = [
	"node",
	"-e",
	`const fs = require("node:fs"), path = require("node:path");
const dirs = ["/home/pwuser/Downloads", ...fs.readdirSync("/tmp").filter((d) => d.startsWith("playwright-artifacts-")).map((d) => "/tmp/" + d)];
const files = []; let skipped = 0, total = 0;
for (const dir of dirs) {
	let names = [];
	try { names = fs.readdirSync(dir); } catch { continue; }
	for (const name of names) {
		const p = path.join(dir, name);
		const st = fs.lstatSync(p);
		if (!st.isFile() || files.length >= ${PULL_MAX_FILES} || total + st.size > ${PULL_MAX_BYTES}) { skipped++; continue; }
		total += st.size;
		files.push({ name, size: st.size, data: fs.readFileSync(p).toString("base64") });
	}
}
process.stdout.write(JSON.stringify({ files, skipped }));`,
];

// ── The manager ─────────────────────────────────────────────────────────

export class BrowserError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		readonly detail: Record<string, unknown> = {},
	) {
		super(code);
	}
}

export interface BrowserView {
	id: string;
	work: string;
	ports: number[];
	expiresAt: string;
	running: boolean;
}

export interface BrowserManagerDeps {
	docker: BrowserDocker;
	maxTotal: number;
	/** Is the work still active (not closed or cleaned)? */
	workActive(ownerUserId: string, work: string): Promise<boolean>;
	/** Is the agent's session running? */
	sessionRunning(sessionId: string): Promise<boolean>;
	/**
	 * Runs once CDP answers, before `open` returns (the port forwarding). A
	 * failure removes the browser and fails `open`: a browser whose authorised
	 * ports do not work is not handed out.
	 */
	onReady?(containerId: string, view: BrowserView, owner: BrowserOwner): Promise<void>;
	now?: () => number;
}

/** A label set this module wrote — anything else under the kind label is removed. */
function viewOf(c: BrowserContainer): BrowserView | null {
	const id = c.name.startsWith(BROWSER_NAME_PREFIX) ? c.name.slice(BROWSER_NAME_PREFIX.length) : "";
	const expires = Date.parse(c.labels[BROWSER_LABELS.expires] ?? "");
	const work = c.labels[BROWSER_LABELS.work] ?? "";
	if (!isBrowserId(id) || Number.isNaN(expires) || !work) return null;
	const ports = (c.labels[BROWSER_LABELS.ports] ?? "").split(",").filter(Boolean).map(Number);
	return { id, work, ports, expiresAt: new Date(expires).toISOString(), running: c.running };
}

export class BrowserManager {
	private readonly now: () => number;
	/** open() runs one at a time: the caps are counted and then a container created. */
	private openChain: Promise<unknown> = Promise.resolve();
	private timer: NodeJS.Timeout | null = null;

	constructor(private readonly deps: BrowserManagerDeps) {
		this.now = deps.now ?? Date.now;
	}

	get enabled(): boolean {
		return this.deps.maxTotal > 0;
	}

	async open(owner: BrowserOwner, ports: number[], ttlMs: number): Promise<BrowserView> {
		const run = this.openChain.then(() => this.openLocked(owner, ports, ttlMs));
		this.openChain = run.catch(() => undefined);
		return run;
	}

	private async openLocked(
		owner: BrowserOwner,
		ports: number[],
		ttlMs: number,
	): Promise<BrowserView> {
		if (!this.enabled) throw new BrowserError(503, "browser-disabled");
		// An expired browser no longer exists for anyone (find/list): it must
		// not hold its work's slot or the total until the next sweep either.
		const all = await this.deps.docker.list();
		const live: BrowserContainer[] = [];
		for (const c of all) {
			if (this.expired(c)) await this.deps.docker.remove(c.id).catch(() => live.push(c));
			else live.push(c);
		}
		const mine = live.find(
			(c) =>
				c.labels[BROWSER_LABELS.owner] === owner.ownerUserId &&
				c.labels[BROWSER_LABELS.work] === owner.work,
		);
		if (mine) throw new BrowserError(409, "browser-work-limit", { id: viewOf(mine)?.id, limit: 1 });
		if (live.length >= this.deps.maxTotal)
			throw new BrowserError(409, "browser-total-limit", { limit: this.deps.maxTotal });
		// Fail closed, never pulled: the image is the reviewed one or nothing (§2).
		if (!(await this.deps.docker.imageExists(BROWSER_IMAGE)))
			throw new BrowserError(503, "browser-image-missing", { image: BROWSER_IMAGE });

		const id = randomBytes(6).toString("hex");
		const expiresAt = new Date(this.now() + ttlMs);
		const containerId = await this.deps.docker.createAndStart(
			browserCreateSpec(id, owner, ports, expiresAt),
		);
		// Ready = CDP answers. Chromium aborts when its sandbox cannot start
		// (there is no --no-sandbox to fall back to), so a browser that never
		// answers is removed and `open` fails: the feature is unavailable
		// rather than unsandboxed (#9639, design §8.3).
		const deadline = this.now() + READY_TIMEOUT_MS;
		try {
			for (;;) {
				if (!(await this.deps.docker.isRunning(containerId))) break;
				if (await this.deps.docker.cdpReady(containerId).catch(() => false)) {
					const view = {
						id,
						work: owner.work,
						ports,
						expiresAt: expiresAt.toISOString(),
						running: true,
					};
					try {
						await this.deps.onReady?.(containerId, view, owner);
					} catch (err) {
						logger.error(`[browser] ${browserName(id)} setup failed: ${(err as Error).message}`);
						await this.deps.docker.remove(containerId).catch(() => undefined);
						throw new BrowserError(503, "browser-forward-failed");
					}
					return view;
				}
				if (this.now() >= deadline) break;
				await new Promise((r) => setTimeout(r, READY_POLL_MS));
			}
		} catch (err) {
			if (err instanceof BrowserError) throw err;
			logger.warn(`[browser] ${browserName(id)} readiness check failed: ${(err as Error).message}`);
		}
		// Chromium's own words (e.g. «No usable sandbox!») are the only record
		// of why: the container goes next.
		const tail = await this.deps.docker.logTail(containerId).catch(() => "");
		logger.error(`[browser] ${browserName(id)} did not start:\n${tail.trim().slice(-2000)}`);
		await this.deps.docker.remove(containerId).catch((err: Error) => {
			logger.error(
				`[browser] ${browserName(id)} did not start and was not removed: ${err.message}`,
			);
		});
		throw new BrowserError(503, "browser-failed-to-start");
	}

	/** Past its expiry a browser does not exist, whether or not the sweep has removed it yet. */
	private expired(c: BrowserContainer): boolean {
		const v = viewOf(c);
		return v !== null && Date.parse(v.expiresAt) <= this.now();
	}

	/**
	 * Is `c` the browser of this agent IN this work, and alive? The one
	 * predicate behind list, find (tunnel, close, pull): «that agent and that
	 * work» (design §4.1) — every work of an agent shares its container, so a
	 * session in another work, or in the main checkout, must not see, close or
	 * pull it (#983, A).
	 */
	private ownedBy(c: BrowserContainer, agentId: string, work: string): boolean {
		return (
			c.labels[BROWSER_LABELS.agent] === agentId &&
			c.labels[BROWSER_LABELS.work] === work &&
			!this.expired(c)
		);
	}

	/** The agent's browsers in this work (one at most). */
	async list(agentId: string, work: string): Promise<BrowserView[]> {
		return (await this.deps.docker.list())
			.filter((c) => this.ownedBy(c, agentId, work))
			.flatMap((c) => viewOf(c) ?? []);
	}

	/**
	 * The agent's browser `id` in this work, or nothing: another agent's,
	 * another work's and an expired one are the same 404 as a missing one.
	 */
	async find(
		agentId: string,
		work: string,
		id: string,
	): Promise<(BrowserView & { containerId: string }) | null> {
		if (!isBrowserId(id)) return null;
		const c = (await this.deps.docker.list()).find(
			(x) => x.name === browserName(id) && this.ownedBy(x, agentId, work),
		);
		const v = c && viewOf(c);
		return c && v ? { ...v, containerId: c.id } : null;
	}

	/**
	 * The browser's downloads (`st browser pull`, design §2): they stay in its
	 * tmpfs — `docker cp` cannot read a tmpfs — so a fixed script lists and
	 * reads them inside. Only regular files (lstat: no symlink, no device) in
	 * the download directories, capped in count and size; the caps are checked
	 * again here, the script being the browser's side.
	 */
	async pull(agentId: string, work: string, id: string): Promise<PulledFiles> {
		const b = await this.find(agentId, work, id);
		if (!b) throw new BrowserError(404, "browser-not-found");
		const r = await this.deps.docker.run(b.containerId, PULL_SCRIPT);
		let got: PulledFiles;
		try {
			got = JSON.parse(r.out) as PulledFiles;
		} catch {
			throw new BrowserError(502, "browser-pull-failed");
		}
		if (r.code !== 0 || !Array.isArray(got.files) || got.files.length > PULL_MAX_FILES)
			throw new BrowserError(502, "browser-pull-failed");
		let total = 0;
		for (const f of got.files) {
			if (typeof f.name !== "string" || typeof f.data !== "string")
				throw new BrowserError(502, "browser-pull-failed");
			total += Buffer.byteLength(f.data, "base64");
		}
		if (total > PULL_MAX_BYTES) throw new BrowserError(502, "browser-pull-failed");
		return { files: got.files, skipped: Number(got.skipped) || 0 };
	}

	async close(agentId: string, work: string, id: string): Promise<void> {
		const b = await this.find(agentId, work, id);
		if (!b) throw new BrowserError(404, "browser-not-found");
		await this.deps.docker.remove(b.containerId);
	}

	/**
	 * Removes what must not live: expired, dead (Chromium crashed or was
	 * OOM-killed), its work no longer active, its agent's session stopped, or
	 * labels this module did not write. A failed lookup keeps the browser
	 * until the next sweep — its expiry still bounds it.
	 */
	async sweep(): Promise<number> {
		let removed = 0;
		for (const c of await this.deps.docker.list()) {
			const v = viewOf(c);
			let why: string | null = null;
			try {
				if (!v) why = "unknown labels";
				else if (Date.parse(v.expiresAt) <= this.now()) why = "expired";
				else if (!c.running) why = "not running";
				else if (!(await this.deps.workActive(c.labels[BROWSER_LABELS.owner] ?? "", v.work)))
					why = "work not active";
				else if (!(await this.deps.sessionRunning(c.labels[BROWSER_LABELS.session] ?? "")))
					why = "session not running";
			} catch (err) {
				logger.warn(`[browser] sweep could not check ${c.name}: ${(err as Error).message}`);
				continue;
			}
			if (!why) continue;
			try {
				await this.deps.docker.remove(c.id);
				removed++;
				logger.info(`[browser] removed ${c.name}: ${why}`);
			} catch (err) {
				logger.warn(`[browser] could not remove ${c.name} (${why}): ${(err as Error).message}`);
			}
		}
		return removed;
	}

	/** Boot and shutdown: no browser outlives the backend that tunnels to it (§5). */
	async removeAll(): Promise<number> {
		const all = await this.deps.docker.list();
		const results = await Promise.allSettled(all.map((c) => this.deps.docker.remove(c.id)));
		results.forEach((r, i) => {
			if (r.status === "rejected")
				logger.error(`[browser] could not remove ${all[i].name}: ${(r.reason as Error).message}`);
		});
		const removed = results.filter((r) => r.status === "fulfilled").length;
		if (all.length > 0) logger.info(`[browser] removed ${removed}/${all.length} browser(s)`);
		return removed;
	}

	/** For /admin/stats: how many live and their memory. */
	async stats(): Promise<{ count: number; memoryBytes: number; maxTotal: number }> {
		const all = await this.deps.docker.list();
		const mem = await Promise.all(all.map((c) => this.deps.docker.memoryBytes(c.id)));
		return {
			count: all.length,
			memoryBytes: mem.reduce<number>((a, b) => a + (b ?? 0), 0),
			maxTotal: this.deps.maxTotal,
		};
	}

	startSweeper(): void {
		if (this.timer) return;
		this.timer = setInterval(() => {
			this.sweep().catch((err: Error) => logger.warn(`[browser] sweep failed: ${err.message}`));
		}, BROWSER_SWEEP_INTERVAL_MS);
		this.timer.unref();
	}

	stopSweeper(): void {
		if (this.timer) clearInterval(this.timer);
		this.timer = null;
	}
}
