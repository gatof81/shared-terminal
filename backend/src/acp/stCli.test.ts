import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { type AddressInfo, connect as netConnect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";

// `st` (acp-runtime/bin/st) against a server that records every request: a
// help flag must print the usage and reach no route (#302: `st task new
// --help` created a task titled «--help», three times).
let server: Server;
let url = "";
// st browser (#576): the browsers the fake backend holds, and what its tunnel saw.
const browsers: Array<{ id: string; work: string; ports: number[]; expiresAt: string }> = [];
const tunnelAuth: Array<string | undefined> = [];
const seen: string[] = [];
const closingTries = new Map<string, number>();
const sentKeys = new Map<string, number>();
/** Every body POST /messages got, in order (8C: `again`, `project`). */
const sentBodies: Array<Record<string, unknown>> = [];
// Answers by path for the tests that read state (st status); everything else as below.
const fixtures = new Map<string, unknown>();

beforeAll(async () => {
	server = createServer((req, res) => {
		seen.push(`${req.method} ${req.url}`);
		const fixture = fixtures.get(req.url ?? "");
		if (fixture !== undefined)
			return void res
				.writeHead(200, { "content-type": "application/json" })
				.end(JSON.stringify(fixture));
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
				const b = JSON.parse(raw) as { to?: string; body: string; clientId: string };
				sentBodies.push(b);
				// 8C: the Manager's second request to a project for the same message.
				if (b.body === "ya encargado")
					return void res.writeHead(409, { "content-type": "application/json" }).end(
						JSON.stringify({
							error: "manager-already-sent",
							id: 88,
							to: "arq-a",
							conversationId: "c-x",
							state: "running",
						}),
					);
				const prior = sentKeys.get(b.clientId);
				const id = prior ?? sentKeys.size + 1;
				sentKeys.set(b.clientId, id);
				res.writeHead(prior ? 200 : 201, { "content-type": "application/json" }).end(
					JSON.stringify({
						id,
						to_id: (b.to ?? "@lead").replace(/^@/, ""),
						state: "pending",
						replayed: Boolean(prior),
					}),
				);
			});
			return;
		}
		if (req.url === "/api/acp/browsers" && req.method === "POST") {
			const b = {
				id: "0123456789ab",
				work: "w1",
				ports: [],
				expiresAt: "2026-12-21T21:00:00.000Z",
			};
			browsers.push(b);
			return void res.writeHead(201, { "content-type": "application/json" }).end(JSON.stringify(b));
		}
		if (req.url === "/api/acp/browsers" && req.method === "GET")
			return void res
				.writeHead(200, { "content-type": "application/json" })
				.end(JSON.stringify(browsers));
		if (req.url === "/api/acp/browsers/0123456789ab/downloads")
			return void res.writeHead(200, { "content-type": "application/json" }).end(
				JSON.stringify({
					files: [
						{ name: "informe.pdf", size: 3, data: Buffer.from("pdf").toString("base64") },
						{ name: "../../.bashrc", size: 4, data: Buffer.from("evil").toString("base64") },
						{ name: "informe.pdf", size: 3, data: Buffer.from("two").toString("base64") },
					],
					skipped: 1,
				}),
			);
		if (req.url?.startsWith("/api/acp/browsers/") && req.method === "DELETE") {
			browsers.length = 0;
			return void res.writeHead(204).end();
		}
		// The refusal an agent with no live project gets from tasks, secrets and waits.
		if (/^\/api\/acp\/(tasks|secrets|waits)/.test(req.url ?? ""))
			res.writeHead(409, { "content-type": "application/json" }).end('{"error":"no-project"}');
		else res.writeHead(500).end();
	});
	// /ws/browser/<id>: echoes the bytes back, as a TCP peer answering would.
	const wss = new WebSocketServer({ noServer: true });
	server.on("upgrade", (req, socket, head) => {
		tunnelAuth.push(req.headers.authorization);
		wss.handleUpgrade(req, socket, head, (ws) =>
			ws.on("message", (d, isBinary) => ws.send(d, { binary: isBinary })),
		);
	});
	await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
	url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((ok) => server.close(() => ok())));
beforeEach(() => {
	seen.length = 0;
	fixtures.clear();
});

const st = (...args: string[]) => stEnv({}, ...args);
const stEnv = (env: Record<string, string>, ...args: string[]) =>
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
					...env,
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
			"status",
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
			"know search",
			"know show",
			"know add",
			"know verify",
			"know supersede",
			"know invalidate",
			"browser open",
			"browser list",
			"browser close",
			"browser pull",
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
			"note",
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

// 8C §4.8: `again` reaches the backend; `--project` names a project instead of an agent.
describe("st send and st encargos for the Manager (8C)", () => {
	it("--again sends again: true; without it, nothing", async () => {
		await st("send", "@arq-a", "revisá el release");
		expect(sentBodies.at(-1)).not.toHaveProperty("again");
		await st("send", "@arq-a", "--again", "revisá el release");
		expect(sentBodies.at(-1)).toMatchObject({
			to: "@arq-a",
			body: "revisá el release",
			again: true,
		});
	});

	it("--project sends the project and no recipient", async () => {
		const r = await st("send", "--project", "Proyecto A", "--notice", "mirá el CI");
		expect(r.code).toBe(0);
		const b = sentBodies.at(-1);
		expect(b).toMatchObject({ project: "Proyecto A", body: "mirá el CI", notice: true });
		expect(b).not.toHaveProperty("to");
	});

	it("8C.1: --type, --joint and --within (30m, 2h, bare minutes) reach the backend; a notice carries neither", async () => {
		await st(
			"send",
			"--project",
			"Proyecto A",
			"--type",
			"propuesta",
			"--joint",
			"--within",
			"2h",
			"proponé",
		);
		expect(sentBodies.at(-1)).toMatchObject({
			project: "Proyecto A",
			body: "proponé",
			type: "propuesta",
			joint: true,
			within: 120,
		});
		await st("send", "@arq-a", "--joint", "--within", "30m", "¿estado?");
		expect(sentBodies.at(-1)).toMatchObject({
			to: "@arq-a",
			body: "¿estado?",
			joint: true,
			within: 30,
		});
		await st("send", "@arq-a", "--within", "45", "--joint", "x");
		expect(sentBodies.at(-1)).toMatchObject({ within: 45, body: "x" });
		await st("send", "@arq-a", "--notice", "aviso");
		for (const k of ["type", "joint", "within"]) expect(sentBodies.at(-1)).not.toHaveProperty(k);
	});

	it("#1826: --opción=valor is read as the option, never sent as text; a switch with a value is refused", async () => {
		await st(
			"send",
			"--project=Proyecto A",
			"--type=propuesta",
			"--joint",
			"--within=30",
			"¿estado?",
		);
		expect(sentBodies.at(-1)).toEqual({
			project: "Proyecto A",
			body: "¿estado?",
			type: "propuesta",
			joint: true,
			within: 30,
			clientId: expect.any(String),
		});
		const n = sentBodies.length;
		const r = await st("send", "@arq-a", "--joint=true", "x");
		expect(r.code).toBe(2);
		expect(r.err).toContain("--joint no lleva valor");
		expect(sentBodies.length).toBe(n);
	});

	it("manager-already-sent says which request and how to repeat it on purpose", async () => {
		const r = await st("send", "@arq-a", "ya encargado");
		expect(r.code).toBe(1);
		expect(r.err).toContain("ya encargado: #88 a @arq-a (running)");
		expect(r.err).toContain("st encargos");
		expect(r.err).toContain("--again");
	});

	it("st encargos reads every page with its filter, and a revoked project's row says it has no text", async () => {
		const row = (id: number, extra: Record<string, unknown> = {}) => ({
			id,
			rootId: 10,
			to: "arq-a",
			projectId: "p-a",
			projectName: "Proyecto A",
			conversationId: "c-x",
			conversationTitle: "Release",
			body: "Revisá el release",
			notice: false,
			state: "done",
			cancelledAt: null,
			createdAt: "2026-12-31T10:00:00.000Z",
			finishedAt: "2026-12-31T10:05:00.000Z",
			resultText: "Listo: verde",
			origin: { conversationId: "c-t", title: "Mis proyectos", at: "2026-12-31T09:59:00.000Z" },
			...extra,
		});
		fixtures.set("/api/acp/manager/encargos?state=done&project=Proyecto+A", {
			encargos: [row(9)],
			more: true,
		});
		fixtures.set("/api/acp/manager/encargos?state=done&project=Proyecto+A&before=9", {
			encargos: [row(7, { body: null, resultText: null, projectName: "Proyecto B" })],
			more: false,
		});
		const r = await st("encargos", "--hechos", "--project", "Proyecto A");
		expect(r.code).toBe(0);
		expect(r.out.split("\n")).toEqual([
			"#9 encargo a @arq-a · Proyecto A · respondió · pedido de la persona #10 en «Mis proyectos» (2026-12-31 09:59 UTC)",
			"  texto: Revisá el release",
			"  resultado: Listo: verde",
			"#7 encargo a @arq-a · Proyecto B · respondió · pedido de la persona #10 en «Mis proyectos» (2026-12-31 09:59 UTC)",
			"  (el proyecto ya no está en tu lista: sin texto ni resultado)",
			"",
		]);
	});

	it("st encargos with two filters is a usage error and calls nothing", async () => {
		const r = await st("encargos", "--hechos", "--fallidos");
		expect(r.code).toBe(2);
		expect(seen).toEqual([]);
	});
});

describe("st status (inv-sesiones-slots §1.7)", () => {
	const idle = {
		runningIn: [],
		queue: [],
		waitingFor: [],
		questions: [],
		externalWaits: [],
		heldBy: [],
	};
	it("each session of the agent and its project: message, task with its PRs, work and branch, since; the queue with why; waits and questions", async () => {
		fixtures.set("/api/acp/agents", [
			{ name: "qa", ...idle },
			{
				name: "dev",
				...idle,
				checkout: { summary: "atrasado · 3 commits detrás de origin/main (aaaaaaaa)" },
				runningIn: [
					{
						id: 7543,
						conversationId: "c1aaaaaa-0000",
						work: "e6-status",
						taskId: 508,
						since: "2026-12-14T22:40:05.000Z",
					},
					{
						id: 7544,
						conversationId: "c1aaaaaa-0000",
						work: null,
						taskId: null,
						since: "2026-12-14T22:41:00.000Z",
					},
				],
				queue: [
					{
						id: 7550,
						conversationId: null,
						work: "e6-close",
						taskId: 503,
						since: "2026-12-14T22:42:00.000Z",
						wait: { reason: "agent-full" },
					},
				],
				waitingFor: [
					{
						id: 7551,
						conversationId: null,
						work: null,
						taskId: 508,
						since: "2026-12-14T22:43:00.000Z",
						agent: "architect",
					},
				],
				questions: [{ id: 12, messageId: 7543, conversationId: "c1aaaaaa-0000" }],
				externalWaits: [
					{
						id: 3,
						kind: "pr-checks",
						ref: "1181",
						state: "open",
						taskId: 508,
						context: "e6-status",
					},
				],
			},
			// Another project's agent: a name only, left out.
			{ name: "otro", projectId: "p2" },
		]);
		fixtures.set("/api/acp/works?git=1", [
			{
				id: "e6-status",
				branch: "work/e6-status",
				state: "active",
				baseSha: "14e61e83aaaa",
				baseRef: "origin/main",
				createdAt: new Date(Date.now() - 3 * 3600_000).toISOString(),
				git: {
					head: "bbbbbbbb1234",
					headBranch: "work/e6-status",
					reference: "main",
					ahead: 2,
					behind: 0,
				},
			},
		]);
		fixtures.set("/api/acp/tasks", {
			open: [
				{
					id: 508,
					title: "Estado visible entre sesiones",
					note: {
						text: "Decisiones: a\nDescartado: b\nPróximo paso: c",
						by: "dev",
						messageId: 7540,
						at: "2026-12-14T22:30:00.000Z",
					},
					links: [
						{ kind: "pr", ref: "1181" },
						{ kind: "work", ref: "e6-status" },
					],
				},
			],
			done: [],
		});
		const r = await st("status");
		expect(r.err).toBe("");
		expect(r.code).toBe(0);
		expect(r.out.split("\n")).toEqual([
			"@dev (vos)",
			"  checkout principal: atrasado · 3 commits detrás de origin/main (aaaaaaaa)",
			"  corre #7543 · tarea #508 «Estado visible entre sesiones» · PRs #1181 · trabajo e6-status · rama work/e6-status · base origin/main @ 14e61e83 · creado hace 3 h · HEAD bbbbbbbb · 2 adelante y 0 atrás de origin/main · desde 2026-12-14 22:40 UTC",
			"    nota del agente, sin verificar (@dev, mensaje #7540, 2026-12-14 22:30 UTC):",
			"      Decisiones: a",
			"      Descartado: b",
			"      Próximo paso: c",
			"  corre #7544 · conversación c1aaaaaa · desde 2026-12-14 22:41 UTC",
			"  en cola #7550 · tarea #503 · trabajo e6-close · rama work/e6-close · desde 2026-12-14 22:42 UTC · todas las sesiones del agente están ocupadas",
			"  espera la respuesta de @architect a #7551 · tarea #508 «Estado visible entre sesiones» · PRs #1181 · checkout principal · desde 2026-12-14 22:43 UTC",
			"  pregunta abierta #12 a la persona (mensaje #7543)",
			"  espera #3 · checks del PR #1181 · abierta · tarea #508 · trabajo e6-status",
			"@qa",
			"  checkout principal: desconocido · todavía no se comprobó",
			"  sin nada en curso",
			"",
		]);
	});

	it("with no project (no board): what runs, without titles", async () => {
		fixtures.set("/api/acp/agents", [
			{
				name: "dev",
				...idle,
				runningIn: [
					{ id: 1, conversationId: null, work: null, taskId: 9, since: "2026-12-14T22:40:05.000Z" },
				],
			},
		]);
		fixtures.set("/api/acp/works?git=1", []);
		const r = await st("status");
		expect(r.code).toBe(0);
		expect(r.out).toBe(
			"@dev (vos)\n  checkout principal: desconocido · todavía no se comprobó\n  corre #1 · tarea #9 · checkout principal · desde 2026-12-14 22:40 UTC\n",
		);
	});
});

describe("st work list (#1716)", () => {
	it("each work: its base and age, its HEAD and the distance to the reference; without data, said", async () => {
		const at = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
		const w = { agent: "dev", portBase: 20000, note: null, baseSha: "14e61e83aaaa" };
		fixtures.set("/api/acp/works?git=1", [
			{
				...w,
				id: "pr",
				state: "closed",
				branch: "work/pr",
				baseRef: "origin/main",
				createdAt: at(50),
				git: { head: "cccccccc1234", headBranch: "fix/x", reference: "main", ahead: 1, behind: 4 },
			},
			{
				...w,
				id: "suelto",
				state: "active",
				branch: "work/suelto",
				baseRef: null,
				createdAt: at(0),
				git: { head: "dddddddd1234", headBranch: null, reference: null, ahead: null, behind: null },
			},
			{
				...w,
				id: "parado",
				state: "active",
				branch: "work/parado",
				baseRef: "v1",
				createdAt: at(1),
				git: null,
			},
			{
				...w,
				id: "viejo",
				state: "cleaned",
				branch: "work/viejo",
				baseRef: null,
				createdAt: at(1),
				git: null,
			},
		]);
		const r = await st("work", "list");
		expect(r.code).toBe(0);
		expect(seen).toContain("GET /api/acp/works?git=1");
		expect(r.out.split("\n")).toEqual([
			"pr · @dev · closed · rama work/pr · puertos 20000–20099 · base origin/main @ 14e61e83 · creado hace 2 d · HEAD fix/x @ cccccccc · 1 adelante y 4 atrás de origin/main",
			"suelto · @dev · active · rama work/suelto · puertos 20000–20099 · base 14e61e83 · creado hace 0 min · HEAD detached @ dddddddd · sin rama de referencia",
			"parado · @dev · active · rama work/parado · puertos 20000–20099 · base v1 @ 14e61e83 · creado hace 1 h · HEAD sin datos (sesión del agente parada o sin worktree)",
			"viejo · @dev · cleaned · rama work/viejo · puertos 20000–20099 · base 14e61e83 · creado hace 1 h",
			"",
		]);
	});
});

describe("st status names every reason a message waits (#519)", () => {
	it("WAIT_REASON has a text for each code of waitReason.ts, and none other", async () => {
		const { readFileSync } = await import("node:fs");
		const ts = readFileSync(new URL("./waitReason.ts", import.meta.url), "utf8");
		const union = /export type WaitReason =([^;]+);/.exec(ts)?.[1] ?? "";
		const codes = [...union.matchAll(/"([a-z-]+)"/g)].map((m) => m[1]).sort();
		const st = readFileSync(new URL("../../../acp-runtime/bin/st", import.meta.url), "utf8");
		const table = /const WAIT_REASON = \{([^}]+)\}/.exec(st)?.[1] ?? "";
		const keys = [...table.matchAll(/^\s*"?([a-z-]+)"?:/gm)].map((m) => m[1]).sort();
		expect(codes.length).toBeGreaterThan(5);
		expect(keys).toEqual(codes);
	});
});

describe("st task note / handoff with its note (#512)", () => {
	it("a handoff without its note is a usage error and calls nothing", async () => {
		const r = await st("task", "handoff", "7", "@qa");
		expect(r.code).toBe(2);
		expect(seen).toEqual([]);
	});

	it("st task note sends the text as is, and says it was kept", async () => {
		fixtures.set("/api/acp/tasks/7/note", {
			id: 7,
			type: "task",
			status: "doing",
			priority: "normal",
			title: "T",
			note: {
				text: "Decisiones: a\nDescartado: b\nPróximo paso: c",
				by: "dev",
				at: "2026-12-14T23:00:00.000Z",
				messageId: 1,
			},
		});
		const r = await st("task", "note", "7", "Decisiones: a\nDescartado: b\nPróximo paso: c");
		expect(r.code).toBe(0);
		expect(seen).toEqual(["POST /api/acp/tasks/7/note"]);
		expect(r.out).toContain("nota guardada (");
	});
});

describe("st know (#524) and the lesson at st task done", () => {
	it("st know --help prints its usage and calls nothing", async () => {
		const r = await st("know", "--help");
		expect(r.code).toBe(0);
		expect(r.out).toContain('st know add "título" --category <c> -f archivo');
		expect(r.out).toContain("El conocimiento informa; no autoriza");
		expect(seen).toEqual([]);
	});

	it("st know search prints each entry in one line, with its id, state and who wrote and verified it", async () => {
		fixtures.set("/api/acp/knowledge?q=deploy&state=live", {
			entries: [
				{
					id: 12,
					title: "El deploy se verifica con «Este servidor»",
					state: "current",
					category: "decision",
					projectId: "p",
					author: "owner",
					verifiedBy: "owner",
					external: false,
				},
				{
					id: 9,
					title: "Token sin Deployments",
					state: "unverified",
					category: "known-issue",
					projectId: null,
					author: "qa",
					verifiedBy: null,
					external: true,
				},
			],
			next: null,
		});
		const r = await st("know", "search", "deploy");
		expect(r.code).toBe(0);
		expect(r.out.split("\n")).toEqual([
			"k12 · vigente · decisión · «El deploy se verifica con «Este servidor»» · escrita por la persona",
			"k9 · por verificar · problema conocido · global · «Token sin Deployments» · de @qa · origen externo",
			"",
		]);
	});

	it("closing a bug reminds to register what was learned, with the task as its source", async () => {
		fixtures.set("/api/acp/tasks/7", {
			task: { version: 3 },
			id: 7,
			type: "bug",
			status: "done",
			priority: "normal",
			title: "Falla",
			resolution: "done",
		});
		const r = await st("task", "done", "7");
		expect(r.code).toBe(0);
		expect(r.out).toContain('st know add "título" --category … --source task:7 -f texto.md');
	});
});

// ── st browser (#576) ───────────────────────────────────────────────────────

describe("st browser", () => {
	it("a bad --ports, --ttl or id is a usage error before any request", async () => {
		for (const args of [
			["browser", "open", "--ports", "abc"],
			["browser", "open", "--ttl", "3d"],
			["browser", "close", "../x"],
			["browser", "nope"],
		]) {
			const r = await st(...args);
			expect(r.code, args.join(" ")).toBe(2);
		}
		expect(seen).toEqual([]);
	});

	it("pull writes the downloads under safe names, never outside the directory nor over a file", async () => {
		const dir = mkdtempSync(join(tmpdir(), "st-pull-"));
		try {
			const r = await st("browser", "pull", "0123456789ab", dir);
			expect(r.code, r.err).toBe(0);
			expect(readdirSync(dir).sort()).toEqual(["1-informe.pdf", "bashrc", "informe.pdf"]);
			expect(readFileSync(join(dir, "informe.pdf"), "utf8")).toBe("pdf");
			expect(readFileSync(join(dir, "1-informe.pdf"), "utf8")).toBe("two");
			expect(r.out).toContain("1 archivo(s) quedaron afuera");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("outside a work it refuses before opening anything", async () => {
		const r = await stEnv({ ST_PORT_BASE: "" }, "browser", "open");
		expect(r.code).toBe(1);
		expect(r.err).toMatch(/desde un trabajo/);
		expect(seen).toEqual([]);
	});

	it("open leaves a local port whose bytes reach /ws/browser/<id> with the bearer; close stops it", async () => {
		// This work's range when there is one (the local port is the first free one).
		const base = (Number(process.env.ST_PORT_BASE) || 41000) + 90;
		const env = { ST_PORT_BASE: String(base), ST_BROWSER_POLL_MS: "200" };
		const open = await stEnv(env, "browser", "open", "--ttl", "45m");
		expect(open.code, open.err).toBe(0);
		const port = Number(/CDP http:\/\/127\.0\.0\.1:(\d+)/.exec(open.out)?.[1]);
		expect(port).toBeGreaterThanOrEqual(base);
		const echoed = await new Promise<string>((resolve, reject) => {
			const s = netConnect(port, "127.0.0.1", () => s.write("GET /json/version"));
			s.on("data", (d) => {
				resolve(d.toString());
				s.destroy();
			});
			s.on("error", reject);
		});
		expect(echoed).toBe("GET /json/version");
		expect(tunnelAuth.at(-1)).toBe("Bearer t");
		expect((await st("browser", "list")).out).toContain(
			`0123456789ab · trabajo w1 · CDP http://127.0.0.1:${port}`,
		);
		const close = await st("browser", "close", "0123456789ab");
		expect(close.out).toContain("navegador 0123456789ab cerrado");
		let up = true;
		for (let i = 0; i < 50 && up; i++) {
			up = await new Promise<boolean>((ok) => {
				const s = netConnect(port, "127.0.0.1", () => {
					s.destroy();
					ok(true);
				});
				s.on("error", () => ok(false));
			});
			if (up) await new Promise((ok) => setTimeout(ok, 50));
		}
		expect(up).toBe(false);
	});
});
