import { spawn } from "node:child_process";
import net from "node:net";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import {
	F_CLOSE,
	F_DATA,
	F_END,
	F_OPEN,
	FrameReader,
	frame,
	MAX_PAYLOAD,
	MAX_STREAMS,
	muxScript,
	PortForwarder,
} from "./forward.js";
import { type BrowserPipe, MAX_BUFFERED_BYTES } from "./tunnel.js";

const until = async (f: () => boolean) => {
	for (let i = 0; i < 300 && !f(); i++) await new Promise((r) => setTimeout(r, 10));
	expect(f()).toBe(true);
};

/** A pipe whose writes are recorded and whose output the test drives. */
function fakePipe() {
	const output = new PassThrough();
	const closers: Array<() => void> = [];
	const p = {
		written: [] as Buffer[],
		ended: false,
		destroyed: false,
		/** What the exec has not taken yet: a test sets it to play one that stopped reading. */
		writableLength: 0,
		write: (b: Buffer) => void p.written.push(Buffer.from(b)),
		end: () => {
			p.ended = true;
		},
		destroy: () => {
			p.destroyed = true;
		},
		output,
		onClose: (cb: () => void) => void closers.push(cb),
		close: () => {
			for (const c of closers) c();
		},
	};
	return p;
}

const portPayload = (port: number) => {
	const b = Buffer.alloc(2);
	b.writeUInt16BE(port);
	return b;
};

describe("FrameReader / frame", () => {
	it("reassembles frames split across chunks and several per chunk", () => {
		const bytes = Buffer.concat([
			frame(F_OPEN, 7, portPayload(20601)),
			frame(F_DATA, 7, Buffer.from("hi")),
		]);
		const r = new FrameReader();
		const out = [
			...r.push(bytes.subarray(0, 5)),
			...r.push(bytes.subarray(5, 14)),
			...r.push(bytes.subarray(14)),
		];
		expect(out.map((f) => [f.type, f.id, f.payload.toString("hex")])).toEqual([
			[F_OPEN, 7, "5079"],
			[F_DATA, 7, Buffer.from("hi").toString("hex")],
		]);
	});

	it("refuses a frame announcing more than the cap", () => {
		const h = Buffer.alloc(9);
		h[0] = F_DATA;
		h.writeUInt32BE(MAX_PAYLOAD + 1, 5);
		expect(() => new FrameReader().push(h)).toThrow();
	});
});

describe("PortForwarder — only the authorised ports reach the agent's container", () => {
	function setup(ports = [20601], o: { relayNeverOpens?: boolean } = {}) {
		const mux = fakePipe();
		const relays: Array<{ container: string; port: number; pipe: ReturnType<typeof fakePipe> }> =
			[];
		const f = new PortForwarder({
			openMux: async () => mux as unknown as BrowserPipe,
			openRelay: async (container, port) => {
				if (o.relayNeverOpens) return new Promise<BrowserPipe>(() => undefined);
				const pipe = fakePipe();
				relays.push({ container, port, pipe });
				return pipe as unknown as BrowserPipe;
			},
		});
		const sent = () => new FrameReader().push(Buffer.concat(mux.written));
		return { f, mux, relays, sent, start: () => f.start("b1", "browser-c", "agent-c", ports) };
	}

	it("relays an authorised port to the agent's container, both ways, data before the relay included", async () => {
		const t = setup();
		await t.start();
		t.mux.output.write(
			Buffer.concat([frame(F_OPEN, 1, portPayload(20601)), frame(F_DATA, 1, Buffer.from("GET /"))]),
		);
		await until(() => t.relays.length === 1);
		expect(t.relays[0]).toMatchObject({ container: "agent-c", port: 20601 });
		await until(() => t.relays[0].pipe.written.length === 1);
		expect(t.relays[0].pipe.written[0].toString()).toBe("GET /");
		t.relays[0].pipe.output.write(Buffer.from("200 OK"));
		await until(() => t.sent().length === 1);
		expect(t.sent()[0]).toMatchObject({ type: F_DATA, id: 1 });
		expect(t.sent()[0].payload.toString()).toBe("200 OK");
		t.mux.output.write(frame(F_END, 1));
		await until(() => t.relays[0].pipe.ended);
	});

	it("refuses any other port without opening a relay", async () => {
		const t = setup();
		await t.start();
		t.mux.output.write(
			Buffer.concat([frame(F_OPEN, 1, portPayload(3001)), frame(F_OPEN, 2, portPayload(20602))]),
		);
		await until(() => t.sent().length === 2);
		expect(t.sent().map((f) => [f.type, f.id])).toEqual([
			[F_CLOSE, 1],
			[F_CLOSE, 2],
		]);
		expect(t.relays).toEqual([]);
	});

	it(`caps the streams at ${MAX_STREAMS}`, async () => {
		const t = setup();
		await t.start();
		for (let i = 1; i <= MAX_STREAMS + 1; i++)
			t.mux.output.write(frame(F_OPEN, i, portPayload(20601)));
		await until(() => t.sent().some((f) => f.type === F_CLOSE && f.id === MAX_STREAMS + 1));
		expect(t.relays.length).toBe(MAX_STREAMS);
	});

	it("drops every stream when the mux ends (the browser removed)", async () => {
		const t = setup();
		await t.start();
		t.mux.output.write(frame(F_OPEN, 1, portPayload(20601)));
		await until(() => t.f.streams("b1") === 1 && t.relays.length === 1);
		t.mux.close();
		expect(t.f.streams("b1")).toBe(0);
		expect(t.relays[0].pipe.ended).toBe(true);
	});

	// #1237: what the backend holds per stream and toward the mux is capped.
	const MiB = Buffer.alloc(1024 * 1024);
	it("cuts a stream whose data piles up while its relay does not open", async () => {
		const t = setup([20601], { relayNeverOpens: true });
		await t.start();
		t.mux.output.write(frame(F_OPEN, 1, portPayload(20601)));
		await until(() => t.f.streams("b1") === 1);
		for (let i = 0; i <= MAX_BUFFERED_BYTES / MiB.length; i++)
			t.mux.output.write(frame(F_DATA, 1, MiB));
		await until(() => t.f.streams("b1") === 0);
		expect(t.sent().map((f) => [f.type, f.id])).toEqual([[F_CLOSE, 1]]);
		expect(t.mux.destroyed).toBe(false);
	});

	it("cuts a stream whose relay stops taking what the page sends, and destroys the relay at once", async () => {
		const t = setup();
		await t.start();
		t.mux.output.write(frame(F_OPEN, 1, portPayload(20601)));
		await until(() => t.relays.length === 1);
		t.relays[0].pipe.writableLength = MAX_BUFFERED_BYTES + 1;
		t.mux.output.write(frame(F_DATA, 1, Buffer.from("more")));
		await until(() => t.f.streams("b1") === 0);
		expect(t.relays[0].pipe.destroyed).toBe(true);
		expect(t.sent().some((f) => f.type === F_CLOSE && f.id === 1)).toBe(true);
	});

	it("destroys the mux when the browser stops taking what comes back, and every stream goes with it", async () => {
		const t = setup();
		await t.start();
		t.mux.output.write(frame(F_OPEN, 1, portPayload(20601)));
		await until(() => t.relays.length === 1);
		t.mux.writableLength = MAX_BUFFERED_BYTES + 1;
		t.relays[0].pipe.output.write(Buffer.from("the app's answer"));
		await until(() => t.mux.destroyed);
		t.mux.close();
		expect(t.f.streams("b1")).toBe(0);
	});

	it("does nothing for a browser without ports", async () => {
		const t = setup([]);
		await t.start();
		expect(t.mux.written).toEqual([]);
	});
});

// ── The real mux script, run with this machine's node ─────────────────────
// Ports from this work's range (ST_PORT_BASE … +99) when there is one; else
// from 20000, below Linux's ephemeral range (32768–60999). A port inside that
// range can be taken at any moment by the source port of some other test's
// connection (the suite runs files in parallel), and the mux swallows its
// bind error: the test then waits on a listener that never comes (#1420).
const BASE = Number(process.env.ST_PORT_BASE ?? 0) || 20000;

/** A port in BASE+70 … BASE+99 nobody listens on or is bound to right now. */
async function freePort(skip: number[] = []): Promise<number> {
	for (let p = BASE + 70; p < BASE + 100; p++) {
		if (skip.includes(p)) continue;
		// Only 127.0.0.1: the test connects there; a taken ::1 changes nothing.
		const free = await new Promise<boolean>((r) => {
			const srv = net.createServer();
			srv.once("error", () => r(false));
			srv.listen(p, "127.0.0.1", () => srv.close(() => r(true)));
		});
		if (free) return p;
	}
	throw new Error(`no free port in ${BASE + 70}–${BASE + 99}`);
}

describe("muxScript (run for real)", () => {
	let child: ReturnType<typeof spawn> | null = null;
	afterEach(() => child?.kill());

	it("listens only on the given ports and frames a connection both ways", async () => {
		const allowed = await freePort();
		const other = await freePort([allowed]);
		const [cmd, ...args] = muxScript([allowed]);
		child = spawn(cmd, args, { stdio: ["pipe", "pipe", "inherit"] });
		const reader = new FrameReader();
		const frames: ReturnType<FrameReader["push"]> = [];
		child.stdout?.on("data", (d: Buffer) => frames.push(...reader.push(d)));
		// Wait for the listener by time, not by attempts: the script sends no
		// "listening" signal (stdout is the frame stream), and a loaded CI runner
		// can take more than 3 s just to start a node child.
		let sock: net.Socket | null = null;
		for (const deadline = Date.now() + 10_000; !sock && Date.now() < deadline; ) {
			sock = await new Promise<net.Socket | null>((r) => {
				const s = net.connect(allowed, "127.0.0.1");
				s.once("connect", () => r(s));
				s.once("error", () => r(null));
			});
			if (!sock) await new Promise((r) => setTimeout(r, 30));
		}
		expect(sock).not.toBeNull();
		const got: string[] = [];
		sock?.on("data", (d) => got.push(d.toString()));
		sock?.write("ping");
		await until(() => frames.some((f) => f.type === F_DATA));
		const open = frames.find((f) => f.type === F_OPEN);
		expect(open?.payload.readUInt16BE(0)).toBe(allowed);
		const id = open?.id ?? 0;
		expect(frames.find((f) => f.type === F_DATA)?.payload.toString()).toBe("ping");
		child.stdin?.write(frame(F_DATA, id, Buffer.from("pong")));
		await until(() => got.join("") === "pong");
		child.stdin?.write(frame(F_CLOSE, id));
		await new Promise((r) => sock?.on("close", r));
		const refused = await new Promise<string>((r) => {
			const s = net.connect(other, "127.0.0.1");
			s.once("connect", () => r("connected"));
			s.once("error", (e: NodeJS.ErrnoException) => r(e.code ?? "error"));
		});
		expect(refused).toBe("ECONNREFUSED");
	}, 20_000);

	it("reports a port it cannot listen on and keeps the others", async () => {
		const [busy, free] = [BASE + 72, BASE + 73];
		const taken = net.createServer();
		await new Promise<void>((r) => taken.listen(busy, "127.0.0.1", r));
		try {
			const [cmd, ...args] = muxScript([busy, free]);
			child = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"] });
			let err = "";
			child.stderr?.on("data", (d: Buffer) => {
				err += d.toString();
			});
			await until(() => err.includes(`st-forward: port ${busy} on 127.0.0.1: EADDRINUSE\n`));
			let ok = false;
			for (const deadline = Date.now() + 10_000; !ok && Date.now() < deadline; ) {
				ok = await new Promise<boolean>((r) => {
					const s = net.connect(free, "127.0.0.1");
					s.once("connect", () => r(s.destroy() === s));
					s.once("error", () => r(false));
				});
				if (!ok) await new Promise((r) => setTimeout(r, 30));
			}
			expect(ok).toBe(true);
		} finally {
			taken.close();
		}
	}, 20_000);

	it("refuses an invalid port", () => {
		expect(() => muxScript([0])).toThrow();
		expect(() => muxScript([70000])).toThrow();
	});
});
