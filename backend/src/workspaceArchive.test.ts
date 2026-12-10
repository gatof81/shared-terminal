import { execFileSync } from "node:child_process";
import { promises as fs, mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { afterAll, describe, expect, it, vi } from "vitest";
import { type ArchivePlan, archiveSource } from "./workspaceArchive.js";
import type { openWorkspaceFile } from "./workspaceFiles.js";

const plan = (files: { name: string; size: number; executable?: boolean }[]): ArchivePlan => ({
	ok: true,
	entries: files.map((f) => ({
		rel: f.name,
		name: f.name,
		type: "file",
		size: f.size,
		mtime: new Date(1_700_000_000_000),
		executable: f.executable ?? false,
	})),
	files: files.length,
	bytes: files.reduce((n, f) => n + f.size, 0),
	excluded: 0,
	truncated: false,
	tooLarge: false,
});

/** An opener whose files are `contents[rel]`, read through a stream `make` builds. */
function opener(
	contents: Record<string, Buffer>,
	make?: (b: Buffer) => NodeJS.ReadableStream,
): { open: typeof openWorkspaceFile; closed: string[] } {
	const closed: string[] = [];
	const open = (async (_sid: string, rel: string) => {
		const b = contents[rel] as Buffer;
		return {
			ok: true,
			rel,
			name: rel,
			size: b.length,
			mtime: new Date(1_700_000_000_000),
			handle: {
				createReadStream: (o: { start: number; end: number }) => {
					if (make) return make(b);
					const s = new PassThrough();
					s.end(b.subarray(o.start, o.end + 1));
					return s;
				},
				close: async () => {
					closed.push(rel);
				},
			},
		};
	}) as unknown as typeof openWorkspaceFile;
	return { open, closed };
}

// Every run made its dirs and left them: /tmp grew by one per extract, for ever.
const extracted: string[] = [];
afterAll(async () => {
	await Promise.all(extracted.map((d) => fs.rm(d, { recursive: true, force: true })));
});

async function extract(source: NodeJS.ReadableStream): Promise<string> {
	const dir = mkdtempSync(path.join(os.tmpdir(), "st-archive-unit-"));
	extracted.push(dir);
	const chunks: Buffer[] = [];
	await pipeline(
		source,
		createGzip(),
		new Writable({
			write(c, _e, cb) {
				chunks.push(c);
				cb();
			},
		}),
	);
	await fs.writeFile(path.join(dir, "a.tgz"), Buffer.concat(chunks));
	execFileSync("tar", ["-xzf", path.join(dir, "a.tgz"), "-C", dir]);
	return dir;
}

describe("archiveSource", () => {
	it("writes each file at its planned size: a grown file is cut, a shrunk one zero-padded", async () => {
		const { open, closed } = opener({ grew: Buffer.from("0123456789"), shrank: Buffer.from("ab") });
		const dir = await extract(
			archiveSource(
				"s",
				plan([
					{ name: "grew", size: 4 },
					{ name: "shrank", size: 5 },
				]),
				{ open },
			),
		);
		expect(await fs.readFile(path.join(dir, "grew"), "utf8")).toBe("0123");
		expect(await fs.readFile(path.join(dir, "shrank"))).toEqual(Buffer.from([0x61, 0x62, 0, 0, 0]));
		expect(closed).toEqual(["grew", "shrank"]);
	});

	it("keeps the execute bit (0755) and 0644 otherwise", async () => {
		const { open } = opener({ "run.sh": Buffer.from("#!/bin/sh\n"), "a.txt": Buffer.from("a") });
		const dir = await extract(
			archiveSource(
				"s",
				plan([
					{ name: "run.sh", size: 10, executable: true },
					{ name: "a.txt", size: 1 },
				]),
				{ open },
			),
		);
		expect((await fs.stat(path.join(dir, "run.sh"))).mode & 0o111).not.toBe(0);
		expect((await fs.stat(path.join(dir, "a.txt"))).mode & 0o111).toBe(0);
	});

	it("a read that fails mid-stream rejects the whole pipeline and closes the file", async () => {
		const { open, closed } = opener({ bad: Buffer.alloc(100) }, () => {
			const s = new PassThrough();
			s.write(Buffer.alloc(10));
			setImmediate(() => s.destroy(new Error("EIO")));
			return s;
		});
		const sink = new PassThrough();
		sink.resume();
		await expect(
			pipeline(
				archiveSource("s", plan([{ name: "bad", size: 100 }]), { open }),
				createGzip(),
				sink,
			),
		).rejects.toThrow("EIO");
		await vi.waitFor(() => expect(closed).toEqual(["bad"]));
	});

	it("a client that leaves destroys the source and closes the open file", async () => {
		const { open, closed } = opener({ big: Buffer.alloc(8 * 1024 * 1024, 1) }, () => {
			// Never ends on its own: only a destroy upstream stops it.
			const s = new PassThrough();
			const tick = setInterval(() => s.write(Buffer.alloc(64 * 1024, 1)), 1);
			s.on("close", () => clearInterval(tick));
			return s;
		});
		let seen = 0;
		const client = new Writable({
			write(c, _e, cb) {
				seen += c.length;
				if (seen > 1024) this.destroy(new Error("client left"));
				else cb();
			},
		});
		await expect(
			pipeline(
				archiveSource("s", plan([{ name: "big", size: 8 * 1024 * 1024 }]), { open }),
				createGzip(),
				client,
			),
		).rejects.toThrow();
		await vi.waitFor(() => expect(closed).toEqual(["big"]));
	});
});
