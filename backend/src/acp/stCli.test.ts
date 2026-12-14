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
const closingTries = new Map<string, number>();
const sentKeys = new Map<string, number>();

beforeAll(async () => {
	server = createServer((req, res) => {
		seen.push(`${req.method} ${req.url}`);
		// #507: `<id>` refused with session-closing until `closingTries[id]` runs out.
		const clean = /^\/api\/acp\/works\/([a-z0-9-]+)\/clean$/.exec(req.url ?? "");
		if (clean) {
			const id = clean[1] as string;
			const left = closingTries.get(id) ?? 0;
			closingTries.set(id, left - 1);
			if (left > 0)
				return void res
					.writeHead(409, { "content-type": "application/json" })
					.end(JSON.stringify({ error: "session-closing", reasons: ["se está cerrando"] }));
			if (id === "otro")
				return void res
					.writeHead(409, { "content-type": "application/json" })
					.end(JSON.stringify({ error: "cleanup-pending", reasons: ["proceso 42 (vite)"] }));
			return void res.writeHead(200, { "content-type": "application/json" }).end(
				JSON.stringify({
					id,
					agent: "dev",
					state: "cleaned",
					branch: `work/${id}`,
					portBase: 20000,
				}),
			);
		}
		// #509: a message store keyed by clientId, as the backend's idempotency answers.
		if (req.method === "POST" && req.url === "/api/acp/messages") {
			let raw = "";
			req.on("data", (c) => {
				raw += c;
			});
			req.on("end", () => {
				const b = JSON.parse(raw) as { to: string; clientId: string };
				const prior = sentKeys.get(b.clientId);
				const id = prior ?? sentKeys.size + 1;
				sentKeys.set(b.clientId, id);
				res.writeHead(prior ? 200 : 201, { "content-type": "application/json" }).end(
					JSON.stringify({
						id,
						to_id: b.to.replace(/^@/, ""),
						state: "pending",
						replayed: Boolean(prior),
					}),
				);
			});
			return;
		}
		// The refusal an agent with no live project gets from tasks, secrets and waits.
		if (/^\/api\/acp\/(tasks|secrets|waits)/.test(req.url ?? ""))
			res.writeHead(409, { "content-type": "application/json" }).end('{"error":"no-project"}');
		else res.writeHead(500).end();
	});
	await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
	url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((ok) => server.close(() => ok())));
beforeEach(() => {
	seen.length = 0;
});

const st = (...args: string[]) =>
	new Promise<{ code: number; out: string; err: string }>((resolve) =>
		execFile(
			process.execPath,
			[new URL("../../../acp-runtime/bin/st", import.meta.url).pathname, ...args],
			{
				env: {
					...process.env,
					ST_URL: url,
					ST_TOKEN: "t",
					ST_AGENT: "dev",
					ST_CLEAN_RETRY_MS: "10",
				},
			},
			(e, out, err) => resolve({ code: e ? Number(e.code ?? 1) : 0, out, err }),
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
		// Asked for: the usage on stdout and exit 0 (#323).
		expect(r.code).toBe(0);
		expect(r.out).toContain('st task new "título"');
		expect(seen).toEqual([]);
	});

	it.each(
		[["--help"], ["send", "@qa", "--help"], ["wait", "-h"]].map((a) => [a.join(" "), a]),
	)("st %s prints the general usage and calls nothing", async (_name, args) => {
		const r = await st(...(args as string[]));
		expect(r.code).toBe(0);
		expect(r.out).toMatch(/^uso:\n {2}st send/);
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

describe("st usage (#323)", () => {
	it("the general usage names every command and every task subcommand", async () => {
		const { out } = await st("--help");
		for (const c of [
			"send",
			"cancel",
			"list",
			"get",
			"agents",
			"work new",
			"work list",
			"work close",
			"work clean",
			"port check",
			"wait pr",
			"wait run",
			"wait deploy",
			"wait list",
			"wait cancel",
			"share",
			"shared get",
			"secret list",
			"secret run",
		])
			expect(out, c).toContain(`st ${c}`);
		for (const t of [
			"goal",
			"epic",
			"new",
			"list",
			"tree",
			"show",
			"move",
			"assign",
			"prio",
			"block",
			"unblock",
			"link",
			"unlink",
			"parent",
			"type",
			"done",
			"handoff",
			"archive",
			"scope-approved",
			"approve",
		])
			expect(out, t).toMatch(new RegExp(`st task [a-z|-]*\\b${t}\\b`));
	});

	it("a usage error still goes to stderr with exit 2", async () => {
		const r = await st("nope");
		expect(r.code).toBe(2);
		expect(r.err).toMatch(/^uso:/);
		expect(seen).toEqual([]);
	});

	it.each([
		[["task", "list"], "no hay tareas"],
		[["secret", "list"], "no hay secretos"],
		[["wait", "list"], "no hay esperas"],
	])("«no project» is said by the command that got it: st %j", async (args, says) => {
		const r = await st(...(args as string[]));
		expect(r.code).toBe(1);
		expect(r.err).toContain(`no estás en un proyecto vivo: ${says} (no-project`);
	});
});

// #507: `st work clean` repeats only a `session-closing` refusal, 3 times at most.
describe("st work clean", () => {
	const POST = (id: string) => `POST /api/acp/works/${id}/clean`;

	it("repeats while the agent's session is closing, then says it cleaned", async () => {
		closingTries.set("cierra", 2);
		const r = await st("work", "clean", "cierra");
		expect(r.code).toBe(0);
		expect(r.out).toContain("cierra · @dev · cleaned");
		expect(seen).toEqual([POST("cierra"), POST("cierra"), POST("cierra")]);
	});

	it("gives up after 3 repeats, with the refusal said as it is", async () => {
		closingTries.set("terco", 9);
		const r = await st("work", "clean", "terco");
		expect(r.code).toBe(1);
		expect(r.err).toContain("(session-closing; reasons:");
		expect(seen).toHaveLength(4);
	});

	it("any other refusal is said at once, never repeated", async () => {
		const r = await st("work", "clean", "otro");
		expect(r.code).toBe(1);
		expect(r.err).toContain("no se limpió: quedó pendiente (cleanup-pending");
		expect(seen).toEqual([POST("otro")]);
	});
});

// #509: `st send` always sends a clientId from what it sends; a repeat is said, `--again` is new.
describe("st send's clientId", () => {
	it("the same send twice is one message, said as already sent; --again sends another", async () => {
		const before = sentKeys.size;
		const one = await st("send", "@qa", "revisá", "#12");
		expect(one.code).toBe(0);
		expect(one.out).toMatch(/^mensaje #(\d+) para @qa/);
		const twice = await st("send", "@qa", "revisá", "#12");
		expect(twice.code).toBe(0);
		expect(twice.out).toContain("ya enviado: es el mensaje");
		expect(twice.out).toContain("--again");
		const other = await st("send", "@qa", "--task", "3", "revisá", "#12");
		expect(other.out).toMatch(/^mensaje #/);
		const again = await st("send", "@qa", "--again", "revisá", "#12");
		expect(again.out).toMatch(/^mensaje #/);
		expect(sentKeys.size).toBe(before + 3);
		for (const k of sentKeys.keys()) expect(k).toMatch(/^[0-9a-f]{40}$/);
	});
});
