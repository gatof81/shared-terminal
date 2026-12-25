/**
 * browser/forward.ts — the authorised ports of an isolated browser (#576
 * phase 1, design final §4.2): inside the browser, `localhost:<port>` reaches
 * that port of the agent's own container, and nothing else.
 *
 *   page ⇄ mux listener (browser container, one long-lived exec)
 *        ⇄ backend (checks the port again, per connection)
 *        ⇄ relay exec in the agent's container ⇄ localhost:<port>
 *
 * The browser has no network, so the mux's listeners are the only thing a page
 * can connect to besides CDP; they listen only on the authorised ports, and
 * the backend refuses any other port a mux could name. The agent's side is an
 * exec to its OWN loopback (a dev server listening on 127.0.0.1 only is
 * reached), never a network path: the browser gains no route of its own.
 * What that app itself proxies (a dev proxy to a backend) is the app's reach,
 * as in CI (design §4, first limit).
 */

import { logger } from "../logger.js";
import { type BrowserPipe, MAX_BUFFERED_BYTES } from "./tunnel.js";

// ── Frames (mux ⇄ backend) ──────────────────────────────────────────────
// type(1) · stream id(4, BE) · length(4, BE) · payload
export const F_OPEN = 1; // mux → backend: payload = port (2, BE)
export const F_DATA = 2;
export const F_END = 3; // half-close
export const F_CLOSE = 4; // gone
const HEADER = 9;
/** Larger payloads are split; a frame announcing more is a broken mux. */
export const MAX_PAYLOAD = 1024 * 1024;
/** Concurrent forwarded connections per browser (a dev page opens tens at most). */
export const MAX_STREAMS = 64;

export function frame(type: number, id: number, payload: Buffer = Buffer.alloc(0)): Buffer {
	const h = Buffer.alloc(HEADER);
	h[0] = type;
	h.writeUInt32BE(id, 1);
	h.writeUInt32BE(payload.length, 5);
	return Buffer.concat([h, payload]);
}

/** Incremental parser: feed bytes, get whole frames. Throws on a broken stream. */
export class FrameReader {
	private buf: Buffer = Buffer.alloc(0);
	push(chunk: Buffer): Array<{ type: number; id: number; payload: Buffer }> {
		this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);
		const out: Array<{ type: number; id: number; payload: Buffer }> = [];
		while (this.buf.length >= HEADER) {
			const len = this.buf.readUInt32BE(5);
			if (len > MAX_PAYLOAD) throw new Error(`frame of ${len} bytes`);
			if (this.buf.length < HEADER + len) break;
			out.push({
				type: this.buf[0],
				id: this.buf.readUInt32BE(1),
				payload: this.buf.subarray(HEADER, HEADER + len),
			});
			this.buf = this.buf.subarray(HEADER + len);
		}
		return out;
	}
}

/**
 * The mux, run inside the browser container: a listener per authorised port
 * on 127.0.0.1 and ::1 (Chromium may resolve localhost to either), each
 * accepted connection a stream of frames on stdout; frames on stdin answer.
 * Exits with its stdin (the backend gone or the exec closed).
 */
export function muxScript(ports: readonly number[]): string[] {
	for (const p of ports)
		if (!Number.isInteger(p) || p < 1 || p > 65535) throw new Error(`bad port ${p}`);
	const src = `
const net = require("node:net");
const ports = ${JSON.stringify([...ports])};
const socks = new Map();
let next = 1;
const send = (t, id, p = Buffer.alloc(0)) => {
	for (let o = 0; o === 0 || o < p.length; o += ${MAX_PAYLOAD}) {
		const part = p.subarray(o, o + ${MAX_PAYLOAD});
		const h = Buffer.alloc(9); h[0] = t; h.writeUInt32BE(id, 1); h.writeUInt32BE(part.length, 5);
		process.stdout.write(Buffer.concat([h, part]));
	}
};
for (const port of ports) for (const host of ["127.0.0.1", "::1"]) {
	const srv = net.createServer((s) => {
		const id = next++;
		socks.set(id, s);
		const pb = Buffer.alloc(2); pb.writeUInt16BE(port);
		send(${F_OPEN}, id, pb);
		s.on("data", (d) => send(${F_DATA}, id, d));
		s.on("end", () => send(${F_END}, id));
		s.on("close", () => { if (socks.delete(id)) send(${F_CLOSE}, id); });
		s.on("error", () => s.destroy());
	});
	// The page just gets a refused connection on this port; the reason (an
	// authorised port already taken in the browser container, say) goes to
	// stderr, which the backend logs (index.ts), and the other ports go on.
	srv.on("error", (e) => process.stderr.write("st-forward: port " + port + " on " + host + ": " + (e.code || e.message) + "\\n"));
	srv.listen(port, host);
}
let buf = Buffer.alloc(0);
process.stdin.on("data", (d) => {
	buf = Buffer.concat([buf, d]);
	while (buf.length >= 9) {
		const len = buf.readUInt32BE(5);
		if (buf.length < 9 + len) break;
		const t = buf[0], id = buf.readUInt32BE(1), p = buf.subarray(9, 9 + len);
		buf = buf.subarray(9 + len);
		const s = socks.get(id);
		if (!s) continue;
		if (t === ${F_DATA}) s.write(p);
		else if (t === ${F_END}) s.end();
		else if (t === ${F_CLOSE}) { socks.delete(id); s.destroy(); }
	}
});
process.stdin.on("end", () => process.exit(0));
`;
	return ["node", "-e", src];
}

// ── The backend side ────────────────────────────────────────────────────

export interface PortForwarderDeps {
	/** The mux exec in the browser container. */
	openMux(browserContainerId: string, ports: readonly number[]): Promise<BrowserPipe>;
	/** A relay exec in the agent's container to its `localhost:<port>`. */
	openRelay(agentContainerId: string, port: number): Promise<BrowserPipe>;
}

interface Stream {
	pipe: BrowserPipe | null;
	pending: Buffer[];
	pendingBytes: number;
	ended: boolean;
	closed: boolean;
}

/** One per browser with ports; lives as long as its mux exec. */
export class PortForwarder {
	private readonly running = new Map<string, { mux: BrowserPipe; streams: Map<number, Stream> }>();

	constructor(private readonly deps: PortForwarderDeps) {}

	/** Open streams of browser `id` (tests). */
	streams(id: string): number {
		return this.running.get(id)?.streams.size ?? 0;
	}

	async start(
		browserId: string,
		browserContainerId: string,
		agentContainerId: string,
		ports: readonly number[],
	): Promise<void> {
		if (ports.length === 0 || this.running.has(browserId)) return;
		const allowed = new Set(ports);
		const mux = await this.deps.openMux(browserContainerId, ports);
		const streams = new Map<number, Stream>();
		this.running.set(browserId, { mux, streams });
		const reader = new FrameReader();
		// What the backend holds is capped (#1237): a page that sends to an app
		// that does not read, a relay slow to open, or a mux that does not take
		// what comes back could otherwise grow the backend without bound — 64
		// streams times whatever they hold. Past MAX_BUFFERED_BYTES a stream is
		// cut; past it toward the mux, the mux goes (and every stream with it).
		let muxGone = false;
		const toMux = (type: number, id: number, payload?: Buffer) => {
			if (muxGone) return;
			mux.write(frame(type, id, payload));
			if (mux.writableLength <= MAX_BUFFERED_BYTES) return;
			muxGone = true;
			logger.warn(`[browser] forwarder of ${browserId}: the browser is not reading, closed`);
			mux.destroy();
		};
		/** `now`: the stream overflowed — its relay goes at once, not after the grace. */
		const drop = (id: number, tell: boolean, now = false) => {
			const s = streams.get(id);
			if (!s) return;
			streams.delete(id);
			s.closed = true;
			s.pending = [];
			s.pipe?.end();
			const p = s.pipe;
			if (p && now) p.destroy();
			else if (p) setTimeout(() => p.destroy(), 5_000).unref();
			if (tell) toMux(F_CLOSE, id);
		};

		mux.output.on("data", (chunk: Buffer) => {
			let frames: ReturnType<FrameReader["push"]>;
			try {
				frames = reader.push(chunk);
			} catch (err) {
				logger.warn(`[browser] forwarder of ${browserId}: ${(err as Error).message}`);
				mux.destroy();
				return;
			}
			for (const f of frames) {
				if (f.type === F_OPEN) {
					const port = f.payload.length === 2 ? f.payload.readUInt16BE(0) : -1;
					// The mux listens only on these; checked again here, per
					// connection, so a mux that names another port reaches nothing.
					if (!allowed.has(port) || streams.has(f.id) || streams.size >= MAX_STREAMS) {
						toMux(F_CLOSE, f.id);
						continue;
					}
					const s: Stream = {
						pipe: null,
						pending: [],
						pendingBytes: 0,
						ended: false,
						closed: false,
					};
					streams.set(f.id, s);
					this.deps.openRelay(agentContainerId, port).then(
						(pipe) => {
							if (s.closed) return void pipe.destroy();
							s.pipe = pipe;
							for (const d of s.pending) pipe.write(d);
							s.pending = [];
							s.pendingBytes = 0;
							if (s.ended) pipe.end();
							pipe.output.on("data", (d: Buffer) => {
								for (let o = 0; o < d.length; o += MAX_PAYLOAD)
									toMux(F_DATA, f.id, d.subarray(o, o + MAX_PAYLOAD));
							});
							pipe.onClose(() => drop(f.id, true));
						},
						(err: Error) => {
							logger.warn(`[browser] relay to port ${port} failed: ${err.message}`);
							drop(f.id, true);
						},
					);
					continue;
				}
				const s = streams.get(f.id);
				if (!s) continue;
				if (f.type === F_DATA) {
					if (s.pipe) {
						s.pipe.write(f.payload);
						if (s.pipe.writableLength > MAX_BUFFERED_BYTES) drop(f.id, true, true);
					} else {
						s.pending.push(Buffer.from(f.payload));
						s.pendingBytes += f.payload.length;
						if (s.pendingBytes > MAX_BUFFERED_BYTES) drop(f.id, true, true);
					}
				} else if (f.type === F_END) {
					s.ended = true;
					s.pipe?.end();
				} else if (f.type === F_CLOSE) drop(f.id, false);
			}
		});
		// The browser removed (close, sweep, expiry) ends its mux: every stream goes.
		mux.onClose(() => {
			for (const id of [...streams.keys()]) drop(id, false);
			this.running.delete(browserId);
		});
	}
}
