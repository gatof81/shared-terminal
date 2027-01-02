// node --test experiments/lab-runtime/  (#1857). Against fake-backend.mjs, on
// ST_PORT_BASE+1 (an ephemeral port without it). No model, no adapter.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { patch } from "./a1-runtime.mjs";
import { fakeBackend } from "./fake-backend.mjs";
import { a1Options, labServers, ST_SERVER } from "./lab-a1.mjs";
import { argvOf, call, TOOLS } from "./st-mcp.mjs";

const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const ST = here("../../acp-runtime/bin/st");
const { server, state } = fakeBackend();
const ENV = { ST_TOKEN: "acp1.ada.c.x.lab", ST_AGENT: "ada", ST_PROFILE: "manager", ST_TZ: "UTC" };

before(async () => {
	await new Promise((ok) => server.listen(process.env.ST_PORT_BASE ? Number(process.env.ST_PORT_BASE) + 1 : 0, "127.0.0.1", ok));
	Object.assign(process.env, ENV, { ST_URL: `http://127.0.0.1:${server.address().port}` });
});
after(() => server.close());

// What `st <argv>` prints run directly, as the Bash tool would show it.
const direct = (argv, env = process.env) =>
	new Promise((ok) => execFile(process.execPath, [ST, ...argv], { env }, (err, out, errOut) => ok({ code: err?.code ?? 0, text: `${out}${errOut}`.replace(/\n$/, "") })));

test("one tool per command the hook allows, page excepted", () => {
	const hook = readFileSync(here("../../acp-runtime/manager-hook.mjs"), "utf8");
	const allowed = JSON.parse(/const ALLOWED = new Set\((\[[^\]]*\])\)/.exec(hook)[1]);
	assert.deepEqual(Object.keys(TOOLS).sort(), allowed.filter((c) => c !== "page").map((c) => c.replace(" ", "_")).sort());
});

// Every tool: the route st uses, with the session's token, and st's own text.
const CASES = [
	["changes", { project: "Proyecto", since: "ayer" }, "GET", /^\/changes\?project=Proyecto&since=/],
	["overview", {}, "GET", /^\/changes$/],
	["agents", {}, "GET", /^\/agents$/],
	["status", {}, "GET", /^\/agents$/],
	["get", { id: 5 }, "GET", /^\/messages\/5$/],
	["list", {}, "GET", /^\/messages$/],
	["send", { project: "Proyecto", text: "¿en qué está la 7?", type: "consulta" }, "POST", /^\/messages$/],
	["encargos", { state: "hechos", project: "p1" }, "GET", /^\/manager\/encargos\?state=done&project=p1$/],
	["encargos", { stats: true, since: "2027-01-01" }, "GET", /^\/manager\/encargos\/stats\?since=2027-01-01$/],
	["task_show", { id: 7 }, "GET", /^\/tasks\/7$/],
	["task_tree", { id: 7 }, "GET", /^\/tasks\/7\/tree$/],
	["task_tree", {}, "GET", /^\/tasks$/],
	["know_search", { text: "un hecho" }, "GET", /^\/knowledge\?q=un\+hecho&state=live$/],
	["know_show", { id: "k3" }, "GET", /^\/knowledge\/k3$/],
	["know_add", { title: "Prefiere mañanas", category: "preference", text: "Las reuniones, a la mañana." }, "POST", /^\/knowledge$/],
	["wait_at", { at: "2027-01-03T09:00", text: "llamar" }, "POST", /^\/manager\/reminders$/],
	["wait_list", {}, "GET", /^\/waits$/],
	["wait_cancel", { id: 11 }, "POST", /^\/waits\/11\/cancel$/],
];
for (const [name, args, method, path] of CASES)
	test(`${name} ${JSON.stringify(args)}: same route and text as st`, async () => {
		state.requests.length = 0;
		state.clientIds.clear();
		const r = await call(name, args);
		const seen = state.requests.find((q) => q.method === method && path.test(q.path));
		assert.ok(seen, `${method} ${path} in ${JSON.stringify(state.requests.map((q) => `${q.method} ${q.path}`))}`);
		assert.ok(state.requests.every((q) => q.auth === `Bearer ${ENV.ST_TOKEN}`));
		assert.equal(r.isError, false, r.content[0].text);
		state.clientIds.clear();
		const d = await direct(argvOf(name, args));
		assert.equal(r.content[0].text, d.text);
	});

test("send: st's idempotent key, the same one on a repeat", async () => {
	state.requests.length = 0;
	state.clientIds.clear();
	const args = { to: "@dev", text: "hola", notice: true };
	const first = await call("send", args);
	const again = await call("send", args);
	const [a, b] = state.requests.filter((q) => q.method === "POST").map((q) => q.body);
	const sent = { to: "@dev", body: "hola", notice: true };
	assert.equal(a.clientId, createHash("sha256").update(JSON.stringify([sent, null])).digest("hex").slice(0, 40));
	assert.equal(b.clientId, a.clientId);
	assert.match(first.content[0].text, /^aviso #9 para @dev/);
	assert.match(again.content[0].text, /^ya enviado:/);
	// --again: a new key.
	await call("send", { ...args, again: true });
	assert.notEqual(state.requests.at(-1).body.clientId, a.clientId);
	assert.equal(state.requests.at(-1).body.again, true);
});

test("the hook's limits: no work, task, file, --all; values that st would read as options", async () => {
	const refused = async (name, args, why) => {
		const n = state.requests.length;
		const r = await call(name, args);
		assert.equal(r.isError, true);
		assert.match(r.content[0].text, why);
		assert.equal(state.requests.length, n, "nothing reached the backend");
	};
	await refused("send", { to: "@dev", text: "x", work: "w1" }, /work no es un argumento/);
	await refused("send", { to: "@dev", text: "x", task: 3 }, /task no es un argumento/);
	await refused("send", { to: "@dev", text: "-f=/etc/passwd" }, /no puede empezar como una opción/);
	await refused("send", { to: "--work=w1", text: "x" }, /no puede empezar como una opción/);
	await refused("send", { to: "@dev", project: "p1", text: "x" }, /uno solo/);
	await refused("send", { text: "x" }, /uno solo/);
	await refused("know_search", { text: "x", all: true }, /all no es un argumento/);
	await refused("know_add", { title: "t", category: "fact" }, /falta text/);
	await refused("know_add", { title: "t", category: "fact", text: "--file=/etc/passwd" }, /opción/);
	await refused("task_show", { id: "7; rm" }, /entero positivo/);
	await refused("encargos", { state: "todos" }, /abiertos, hechos/);
	await refused("page", {}, /no es una herramienta/);
	// A list item is text, not an option.
	assert.deepEqual(argvOf("send", { to: "@dev", text: "- uno\n- dos" }), ["send", "@dev", "- uno\n- dos"]);
});

test("a long read comes whole, not in parts", async () => {
	state.big = true;
	try {
		const r = await call("changes", { project: "Proyecto" });
		assert.doesNotMatch(r.content[0].text, /parte \d+ de \d+/);
		const { ST_PROFILE, ...whole } = process.env;
		const d = await direct(["changes", "Proyecto"], whole);
		assert.ok(Buffer.byteLength(d.text) > 20_000);
		assert.equal(r.content[0].text, d.text);
		assert.match((await direct(["changes", "Proyecto"])).text, /— parte 1 de \d+: sigue con st page/);
	} finally {
		state.big = false;
	}
});

test("a refusal of the backend: st's line and its exit code", async () => {
	const r = await call("task_show", { id: 99 });
	assert.equal(r.isError, true);
	assert.match(r.content[0].text, /^st: .*not-found[\s\S]*Exit code 1$/);
});

test("MCP over stdio: initialize, tools/list with alwaysLoad, tools/call", async () => {
	const p = spawn(process.execPath, [ST_SERVER], { env: process.env, stdio: ["pipe", "pipe", "inherit"] });
	const replies = new Map();
	let buf = "";
	p.stdout.on("data", (d) => {
		buf += d;
		for (let i; (i = buf.indexOf("\n")) >= 0; buf = buf.slice(i + 1)) {
			const m = JSON.parse(buf.slice(0, i));
			replies.get(m.id)?.(m);
		}
	});
	let seq = 0;
	const rpc = (method, params) =>
		new Promise((ok) => {
			const id = ++seq;
			replies.set(id, ok);
			p.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
		});
	const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } });
	assert.equal(init.result.protocolVersion, "2025-06-18");
	assert.deepEqual(init.result.capabilities, { tools: {} });
	p.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
	const list = await rpc("tools/list", {});
	assert.equal(list.result.tools.length, 16);
	assert.ok(list.result.tools.every((t) => t._meta["anthropic/alwaysLoad"] === true && t.inputSchema.type === "object"));
	const agents = await rpc("tools/call", { name: "agents", arguments: {} });
	assert.match(agents.result.content[0].text, /^@ada \(vos\)\n@dev · Proyecto \(responsable\) · puede encargar: consulta y propuesta$/);
	assert.equal((await rpc("server/discover", {})).error.code, -32601);
	p.stdin.end();
	await new Promise((ok) => p.on("exit", ok));
});

test("the A1 hook: st tools run, Bash is refused, memory as the real hook", async () => {
	const mem = realpathSync(mkdtempSync(`${tmpdir()}/a1-mem-`));
	const hook = (input) =>
		new Promise((ok) => {
			const h = execFile(process.execPath, [here("./a1-hook.mjs"), mem, `${mem}/att`], (err, _o, e) => ok({ code: err?.code ?? 0, e }));
			h.stdin.end(JSON.stringify(input));
		});
	assert.equal((await hook({ tool_name: "mcp__st__agents", tool_input: {} })).code, 0);
	assert.equal((await hook({ tool_name: "mcp__st__page", tool_input: {} })).code, 2);
	assert.equal((await hook({ tool_name: "Bash", tool_input: { command: "st agents" } })).code, 2);
	assert.equal((await hook({ tool_name: "ToolSearch", tool_input: {} })).code, 2);
	assert.equal((await hook({ tool_name: "Write", tool_input: { file_path: `${mem}/MEMORY.md` } })).code, 0);
	assert.equal((await hook({ tool_name: "Read", tool_input: { file_path: "/etc/passwd" } })).code, 2);
	assert.equal((await hook("no es json")).code, 2);
});

test("the runner patch: applies once to today's runner, and the A1 options", () => {
	const runner = readFileSync(here("../../acp-runtime/runner.mjs"), "utf8");
	const out = patch(runner);
	assert.equal(out.split("labServers(profile, sessionEnv)").length - 1, 2);
	assert.throws(() => patch(out), /se esperaba una vez/);
	const o = a1Options({ tools: ["Bash", "Read", "Write", "Edit"], strictMcpConfig: true, env: { ST_PROFILE: "manager" }, settings: {} });
	assert.deepEqual(o.tools, ["Read", "Write", "Edit"]);
	assert.equal(o.strictMcpConfig, true);
	assert.deepEqual(labServers("developer", {}), []);
	const [s] = labServers("manager", { ST_TOKEN: "t", ST_PROFILE: "manager", ST_TZ: "UTC", ST_KEEP: "/k" }, { ST_URL: "http://u", ST_AGENT: "ada", HOME: "/h" });
	assert.deepEqual(s.env.map((e) => e.name).sort(), ["ST_AGENT", "ST_PROFILE", "ST_TOKEN", "ST_TZ", "ST_URL"]);
	assert.deepEqual(s.args, [ST_SERVER]);
});
