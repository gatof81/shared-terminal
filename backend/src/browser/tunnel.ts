/**
 * browser/tunnel.ts — the control tunnel to an isolated browser (#576 phase
 * 1, design final §4.1): agent ⇄ WebSocket `/ws/browser/<id>` ⇄ backend ⇄
 * `docker exec` ⇄ Chromium's CDP on the browser container's loopback.
 *
 * One WebSocket = one TCP connection to CDP, bytes as binary frames (the
 * agent's `st browser` turns a local port into these). The browser has no
 * network: this exec is the only way in, and it reaches CDP's port and
 * nothing else — the relay's target is fixed here, not sent by the agent.
 *
 * Checked on EVERY connection, before any byte flows: the session credential
 * (Bearer acp1, a work's), its run still live (#295), and that browser `id`
 * is that agent's and that work's (labels). Anything else is the same close.
 */

import type { IncomingMessage } from "node:http";
import { PassThrough } from "node:stream";
import type Dockerode from "dockerode";
import type { WebSocket } from "ws";
import type { AgentRow } from "../acp/agents.js";
import { logger } from "../logger.js";
import type { BrowserManager } from "./manager.js";
import { CDP_PORT } from "./spec.js";

export const BROWSER_WS_PREFIX = "/ws/browser/";

/** Concurrent tunnel connections per browser (a Playwright client opens 1–3). */
export const MAX_TUNNELS_PER_BROWSER = 16;
/** A frame from the agent larger than this closes the tunnel (CDP commands are small). */
export const MAX_FRAME_BYTES = 16 * 1024 * 1024;
/**
 * What the backend holds for one tunnel in either direction before it gives
 * up on it: bytes for Chromium that its relay has not taken, or bytes for the
 * agent that its socket has not taken. Past it the tunnel is cut, not slowed:
 * neither side can make the backend (one process: terminal, Chat, every agent)
 * grow without bound by not reading (#1237). CDP's largest answers
 * (screenshots, PDFs) stay well under it.
 */
export const MAX_BUFFERED_BYTES = 32 * 1024 * 1024;

/**
 * After the backend lets go of a relay (EOF on its stdin), how long it waits
 * for the peer's answer to the half-close before it exits anyway.
 */
export const RELAY_LINGER_MS = 5_000;

/**
 * Inside a container: one TCP connection to the given loopback port, piped to
 * stdin/stdout. Both images ship Node. `host` is one of two fixed loopback
 * names, never the agent's: "localhost" (the agent's side of a forwarded port)
 * lets Node try ::1 and 127.0.0.1, since a dev server may listen on either.
 *
 * It exits when its socket closes, and ALSO at most RELAY_LINGER_MS after the
 * backend lets go: stdin's EOF only half-closes the socket, and a peer that
 * never closes its side (a dev server holding a keep-alive, an app with
 * allowHalfOpen) kept the process alive for good — one leftover `node` per
 * connection in the agent's container, or in the browser's, whose pids are
 * capped (#983, OPS-RESULT CU1-F1 3.3). A broken stdout (the exec gone) ends it
 * too.
 */
export function relayScript(port: number, host: "127.0.0.1" | "localhost" = "127.0.0.1"): string[] {
	if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`bad port ${port}`);
	if (host !== "127.0.0.1" && host !== "localhost") throw new Error(`bad host ${host}`);
	return [
		"node",
		"-e",
		`const s = require("node:net").connect({ port: ${port}, host: "${host}", autoSelectFamily: true });
		process.stdin.pipe(s); s.pipe(process.stdout);
		process.stdin.on("end", () => { s.end(); setTimeout(() => process.exit(0), ${RELAY_LINGER_MS}); });
		process.stdout.on("error", () => process.exit(0));
		s.on("close", () => process.exit(0)); s.on("error", () => process.exit(1));`,
	];
}

/** A byte pipe into the browser container (one exec). */
export interface BrowserPipe {
	write(chunk: Buffer): void;
	/** Bytes written and not yet taken by the exec (its stdin). */
	readonly writableLength: number;
	end(): void;
	destroy(): void;
	output: NodeJS.ReadableStream & { pause(): void; resume(): void };
	onClose(cb: () => void): void;
}

/** `cmd` run in `containerId` with its stdin/stdout as a byte pipe. */
export function execPipe(docker: Dockerode) {
	/** `onStderr`: the exec's stderr, else discarded. */
	return async (
		containerId: string,
		cmd: string[],
		onStderr?: (chunk: Buffer) => void,
	): Promise<BrowserPipe> => {
		const exec = await docker.getContainer(containerId).exec({
			Cmd: cmd,
			AttachStdin: true,
			AttachStdout: true,
			AttachStderr: true,
			Tty: false,
		});
		const stream = await exec.start({ hijack: true, stdin: true });
		const output = new PassThrough();
		const stderr = new PassThrough();
		if (onStderr) stderr.on("data", onStderr);
		stderr.resume();
		// Tty:false keeps Docker's 8-byte frame headers: demux them, or CDP's
		// bytes arrive with headers in between.
		docker.modem.demuxStream(stream, output, stderr);
		const closed: Array<() => void> = [];
		let done = false;
		const close = () => {
			if (done) return;
			done = true;
			output.end();
			for (const cb of closed) cb();
		};
		stream.on("end", close);
		stream.on("close", close);
		stream.on("error", close);
		return {
			write: (b) => void stream.write(b),
			get writableLength() {
				return stream.writableLength;
			},
			end: () => stream.end(),
			destroy: () => stream.destroy(),
			output,
			onClose: (cb) => void closed.push(cb),
		};
	};
}

/** A pipe to CDP's port (or any loopback port) of a browser container. */
export function dockerExecPipe(docker: Dockerode) {
	const open = execPipe(docker);
	return (containerId: string, port: number) => open(containerId, relayScript(port));
}

export interface BrowserTunnelDeps {
	verifyToken(token: string): Promise<{ agent: AgentRow; key: string | null } | null>;
	runningIn(agent: AgentRow, key: string): Promise<boolean>;
	browsers: Pick<BrowserManager, "find">;
	openPipe(containerId: string, port: number): Promise<BrowserPipe>;
}

export class BrowserTunnel {
	private readonly open = new Map<string, number>();

	constructor(private readonly deps: BrowserTunnelDeps) {}

	/** How many tunnels are open to browser `id` (tests, stats). */
	count(id: string): number {
		return this.open.get(id) ?? 0;
	}

	serve(ws: WebSocket, req: IncomingMessage): void {
		// Frames that arrive while the checks and the exec run are kept, in order.
		const early: Buffer[] = [];
		let earlyBytes = 0;
		const onEarly = (d: Buffer) => {
			earlyBytes += d.length;
			if (earlyBytes > MAX_FRAME_BYTES) ws.close(1009, "too much before ready");
			else early.push(d);
		};
		ws.on("message", onEarly);
		this.start(ws, req, early, onEarly).catch((err: Error) => {
			logger.warn(`[browser] tunnel failed: ${err.message}`);
			ws.close(1011, "tunnel failed");
		});
	}

	private async start(
		ws: WebSocket,
		req: IncomingMessage,
		early: Buffer[],
		onEarly: (d: Buffer) => void,
	): Promise<void> {
		const refuse = () => ws.close(1008, "Unauthorized");
		const id = (req.url ?? "").slice(BROWSER_WS_PREFIX.length).split(/[?#]/)[0] ?? "";
		const auth = req.headers.authorization ?? "";
		// A failed check throws to serve()'s catch (logged, 1011), never the
		// 1008 of a refused credential.
		const v = auth.startsWith("Bearer acp1.") ? await this.deps.verifyToken(auth.slice(7)) : null;
		// A session's credential of a work: not the runner's, not the main checkout's.
		if (!v || v.key === null || !v.key.startsWith("w:")) return refuse();
		if (!(await this.deps.runningIn(v.agent, v.key))) return refuse();
		// That agent's AND that work's, not expired (find): anything else is the same close.
		const b = await this.deps.browsers.find(v.agent.agent_id, v.key.slice(2), id);
		if (!b || !b.running) return refuse();
		if (this.count(b.id) >= MAX_TUNNELS_PER_BROWSER) return void ws.close(1013, "too many tunnels");
		if (ws.readyState !== ws.OPEN) return;

		this.open.set(b.id, this.count(b.id) + 1);
		let released = false;
		const release = () => {
			if (released) return;
			released = true;
			const n = this.count(b.id) - 1;
			if (n > 0) this.open.set(b.id, n);
			else this.open.delete(b.id);
		};
		let pipe: BrowserPipe;
		try {
			pipe = await this.deps.openPipe(b.containerId, CDP_PORT);
		} catch (err) {
			release();
			throw err;
		}
		if (ws.readyState !== ws.OPEN) {
			release();
			pipe.end();
			pipe.destroy();
			return;
		}

		ws.off("message", onEarly);
		// Toward Chromium: what its relay has not taken stays here; past the cap
		// the tunnel goes (and the exec with what it holds, now).
		const toBrowser = (d: Buffer) => {
			pipe.write(d);
			if (pipe.writableLength <= MAX_BUFFERED_BYTES) return;
			// end() first: the relay gets its EOF if the FIN gets through; if the
			// backlog keeps it from going out, destroy closes the exec connection
			// and Docker closes the relay's stdin (either way it exits, #1274).
			pipe.end();
			pipe.destroy();
			ws.close(1009, "browser not reading");
		};
		for (const d of early) toBrowser(d);
		ws.on("message", (d: Buffer, isBinary: boolean) => {
			if (!isBinary || d.length > MAX_FRAME_BYTES) return void ws.close(1009, "bad frame");
			toBrowser(d);
		});
		// Toward the agent: pausing `output` would not stop Docker's demuxer,
		// which keeps writing into it, so there is no flow control to lean on.
		// An agent whose socket holds more than the cap is cut at once
		// (terminate: a close frame would queue behind what it does not read).
		pipe.output.on("data", (chunk: Buffer) => {
			ws.send(chunk, { binary: true });
			if (ws.bufferedAmount <= MAX_BUFFERED_BYTES) return;
			pipe.end();
			pipe.destroy();
			ws.terminate();
		});
		// Its expiry ends what is open too, not only new connections: the sweep
		// that removes the container may come up to a minute later (#983, D).
		const expiry = setTimeout(
			// The same close as any other (ws "close" below: end, then destroy
			// after the grace), so the relay gets its EOF and exits (#1274).
			() => ws.close(1000, "browser expired"),
			Math.max(0, Date.parse(b.expiresAt) - Date.now()),
		);
		expiry.unref();
		pipe.onClose(() => {
			release();
			ws.close(1000, "browser closed the connection");
		});
		ws.on("close", () => {
			release();
			clearTimeout(expiry);
			// stdin EOF ends the relay (within RELAY_LINGER_MS, whatever its peer
			// does); destroy frees the exec connection here.
			pipe.end();
			setTimeout(() => pipe.destroy(), 5_000).unref();
		});
	}
}
