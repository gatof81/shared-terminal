// ── Docker exec frames ──────────────────────────────────────────────────────
//
// With Tty:false Docker multiplexes an exec's (or a log's) stdout and stderr
// into frames: [type(1)][pad(3)][size(4 BE)] then `size` payload bytes.
// type 1 = stdout, 2 = stderr (0 = stdin and 3 = system error never carry
// output we read). This is the one parser of that format in the backend.

/**
 * Incremental demuxer: feed it the raw chunks as they arrive and it calls
 * `onFrame` once per complete frame, in arrival order. A frame header or
 * payload split across chunks is held until the rest comes. Returning
 * `false` from `onFrame` stops parsing for good: later chunks are ignored
 * (the caller keeps draining the stream, but nothing is buffered).
 *
 * The payload is a view into the received bytes: copy it to keep it past
 * the next chunk only if the caller needs a compact buffer.
 */
export function frameDemuxer(
	onFrame: (type: number, payload: Buffer) => unknown,
): (chunk: Buffer) => void {
	let pending: Buffer = Buffer.alloc(0);
	let stopped = false;
	return (chunk) => {
		if (stopped) return;
		pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
		let off = 0;
		while (off + 8 <= pending.length) {
			const type = pending[off]!;
			const size = pending.readUInt32BE(off + 4);
			if (off + 8 + size > pending.length) break; // partial frame: wait for the rest
			const payload = pending.subarray(off + 8, off + 8 + size);
			off += 8 + size;
			if (onFrame(type, payload) === false) {
				stopped = true;
				pending = Buffer.alloc(0);
				return;
			}
		}
		// Copy the tail so a small partial frame doesn't pin the whole chunk.
		pending = off === pending.length ? Buffer.alloc(0) : Buffer.from(pending.subarray(off));
	};
}

/**
 * Stdout and stderr of a complete multiplexed buffer, in frame-arrival
 * order, as one string. A log panel's view (bootstrap hooks, a browser's
 * log tail): `echo step1; bad-cmd` reads as "step1\nbash: bad-cmd: not
 * found\n" instead of losing the stderr line. Interleaving is per frame,
 * which is as precise as Docker delivers it.
 */
export function demuxDockerOutputAll(raw: Buffer): string {
	const chunks: Buffer[] = [];
	frameDemuxer((type, payload) => {
		if (type === 1 || type === 2) chunks.push(payload);
	})(raw);
	return Buffer.concat(chunks).toString("utf-8");
}
