import { describe, expect, it } from "vitest";
import { frameDemuxer } from "./dockerFrames.js";

function frame(type: number, data: string | Buffer): Buffer {
	const payload = Buffer.isBuffer(data) ? data : Buffer.from(data, "utf-8");
	const header = Buffer.alloc(8);
	header[0] = type;
	header.writeUInt32BE(payload.length, 4);
	return Buffer.concat([header, payload]);
}

function collect() {
	const frames: Array<[number, string]> = [];
	const feed = frameDemuxer((type, payload) => {
		frames.push([type, payload.toString("utf-8")]);
	});
	return { frames, feed };
}

describe("frameDemuxer", () => {
	it("reassembles a frame whose header and payload arrive split across chunks", () => {
		const raw = Buffer.concat([frame(1, "hello"), frame(2, "warn"), frame(1, "")]);
		const { frames, feed } = collect();
		// Byte by byte: every possible split point, headers included.
		for (const b of raw) feed(Buffer.from([b]));
		expect(frames).toEqual([
			[1, "hello"],
			[2, "warn"],
			[1, ""],
		]);
	});

	it("holds a partial tail until the rest arrives", () => {
		const raw = frame(1, "abcdef");
		const { frames, feed } = collect();
		feed(raw.subarray(0, 10));
		expect(frames).toEqual([]);
		feed(raw.subarray(10));
		expect(frames).toEqual([[1, "abcdef"]]);
	});

	it("stops for good when onFrame returns false", () => {
		const seen: string[] = [];
		const feed = frameDemuxer((_type, payload) => {
			seen.push(payload.toString());
			return payload.toString() !== "stop";
		});
		feed(Buffer.concat([frame(1, "a"), frame(1, "stop"), frame(1, "b")]));
		feed(frame(1, "c"));
		expect(seen).toEqual(["a", "stop"]);
	});
});
