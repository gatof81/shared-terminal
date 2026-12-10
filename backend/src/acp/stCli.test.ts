import { execFile } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

// `st` (acp-runtime/bin/st) against a server that records every request: a
// help flag must print the usage and reach no route (#302: `st task new
// --help` created a task titled «--help», three times).
let server: Server;
let url = "";
const seen: string[] = [];

beforeAll(async () => {
	server = createServer((req, res) => {
		seen.push(`${req.method} ${req.url}`);
		res.writeHead(500).end();
	});
	await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
	url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((ok) => server.close(() => ok())));
beforeEach(() => {
	seen.length = 0;
});

const st = (...args: string[]) =>
	new Promise<{ code: number; err: string }>((resolve) =>
		execFile(
			process.execPath,
			[new URL("../../../acp-runtime/bin/st", import.meta.url).pathname, ...args],
			{ env: { ...process.env, ST_URL: url, ST_TOKEN: "t", ST_AGENT: "dev" } },
			(e, _out, err) => resolve({ code: e ? Number(e.code ?? 1) : 0, err }),
		),
	);

describe("st --help", () => {
	it.each(
		[
			["task", "new", "--help"],
			["task", "goal", "-h"],
			["task", "new", "título", "--help"],
		].map((a) => [a.join(" "), a]),
	)("st %s prints the task usage and calls nothing", async (_name, args) => {
		const r = await st(...(args as string[]));
		expect(r.code).toBe(2);
		expect(r.err).toContain('st task new "título"');
		expect(seen).toEqual([]);
	});

	it.each(
		[["--help"], ["send", "@qa", "--help"], ["wait", "-h"]].map((a) => [a.join(" "), a]),
	)("st %s prints the general usage and calls nothing", async (_name, args) => {
		const r = await st(...(args as string[]));
		expect(r.code).toBe(2);
		expect(r.err).toMatch(/^uso: st send/);
		expect(seen).toEqual([]);
	});

	it("after `--` it belongs to the command, not to st", async () => {
		await st("secret", "run", "--", "true", "--help");
		expect(seen).toEqual(["GET /api/acp/secrets/values"]);
	});
});

// An id that is not a positive integer is a usage error before any request:
// `Number("abc")` is NaN, which JSON sends as null — «not given» to the backend.
describe("st with an id that is not one", () => {
	const bad = ["abc", "0", "-1", "1.5", "1e3", "12abc"];
	const cases: [string, (v: string) => string[], string][] = [
		["task new --parent", (v) => ["task", "new", "título", "--parent", v], "--parent"],
		["send --task", (v) => ["send", "@qa", "--task", v, "hola"], "--task"],
		[
			"task done --of",
			(v) => ["task", "done", "7", "--resolution", "duplicate", "--of", v],
			"--of",
		],
		[
			"task scope-approved --question",
			(v) => ["task", "scope-approved", "7", "--question", v],
			"--question",
		],
		[
			"task scope-approved --message",
			(v) => ["task", "scope-approved", "7", "--message", v],
			"--message",
		],
	];
	describe.each(cases)("st %s", (_name, argv, flag) => {
		it.each(bad)("«%s» exits 2 and calls nothing", async (v) => {
			const r = await st(...argv(v));
			expect(r.code).toBe(2);
			expect(r.err).toContain(`${flag} espera un id`);
			expect(seen).toEqual([]);
		});
	});

	it("a valid id goes through to the backend", async () => {
		await st("send", "@qa", "--task", "12", "hola");
		expect(seen).toEqual(["POST /api/acp/messages"]);
	});
});
