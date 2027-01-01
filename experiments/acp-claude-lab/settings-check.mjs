// Settings checker for claude-agent-acp 0.119.0 (#1028, under #875): does Claude Code accept each
// settings file an agent has? Since 0.114.0 an invalid one makes session/new fail -32603 with
// data.settingsErrors, and the agent stops working in that directory (lab-claude-acp.md §4.1).
//
// Per file: a fresh temporary HOME and cwd holding only a COPY of that file (user → HOME/.claude/,
// project → cwd/.claude/), an adapter with a minimal environment and no login, `initialize` and
// `session/new`, never a prompt. It prints the original path and Claude Code's settingsErrors (JSON
// path and message), never the file's contents. Before the files it runs its controls: a file with
// broken syntax and one with an invalid schema must be rejected, and `{}` accepted; otherwise the run
// is INVALID (exit 2), because a pass would prove nothing.
//
// It EXECUTES commands from the files: on session/new Claude Code ran a SessionStart hook,
// apiKeyHelper and the AWS helpers of the copied file (lab, #1028), and neither managedSettings
// `disableAllHooks` nor a credential in the environment stopped them. So it refuses to run as root,
// and the operator runs it in a throwaway container with no network (README, lab-claude-acp.md §4.1).
//
//   node settings-check.mjs --runtime <dir of claude-acp-0.119.0> [--workspace <agent workspace>]…
//                           [--user <file>]… [--project <file>]…
// --workspace <dir> adds <dir>/.st/claude-state/settings.json (the agent's ~/.claude/settings.json)
// and every .claude/settings.json and .claude/settings.local.json under <dir> (its repos and worktrees).
// Exit: 0 all accepted, 1 some rejected, 2 invalid run or a result that is not a settings verdict.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";

const args = process.argv.slice(2);
const opt = (name) => args.flatMap((a, i) => (a === name && args[i + 1] ? [args[i + 1]] : []));
const [runtime] = opt("--runtime");
if (!runtime) {
	console.error("uso: node settings-check.mjs --runtime <claude-acp-0.119.0> [--workspace <dir>]… [--user <archivo>]… [--project <archivo>]…");
	process.exit(2);
}
if (process.getuid?.() === 0) {
	console.error("no corre como root: Claude Code ejecuta comandos de los archivos (hooks, apiKeyHelper). Usá un contenedor descartable, sin red, con un usuario sin privilegios.");
	process.exit(2);
}
const entry = join(runtime, "node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js");
const pkg = JSON.parse(readFileSync(join(runtime, "node_modules/@agentclientprotocol/claude-agent-acp/package.json"), "utf8"));

// Where Claude Code reads each kind from, inside the temporary root.
const place = { user: "home/.claude/settings.json", project: "cwd/.claude/settings.json", local: "cwd/.claude/settings.local.json" };
const files = [...opt("--user").map((f) => ({ kind: "user", path: f })), ...opt("--project").map((f) => ({ kind: basename(f) === "settings.local.json" ? "local" : "project", path: f }))];
for (const ws of opt("--workspace")) {
	const user = join(ws, ".st/claude-state/settings.json");
	if (existsSync(user)) files.push({ kind: "user", path: user });
	for (const f of projectFiles(ws, 0)) files.push({ kind: basename(f) === "settings.local.json" ? "local" : "project", path: f });
}

// .claude/settings{,.local}.json under a workspace: its repos and their worktrees, not dependencies
// nor Claude Code's own state (the user file above).
function projectFiles(dir, depth) {
	if (depth > 6) return [];
	let entries;
	try {
		entries = readdirSync(dir, { withFileTypes: true });
	} catch {
		return [];
	}
	const out = [];
	for (const e of entries) {
		if (!e.isDirectory() || e.isSymbolicLink()) continue;
		const p = join(dir, e.name);
		if (e.name === ".claude") {
			for (const n of ["settings.json", "settings.local.json"]) if (existsSync(join(p, n))) out.push(join(p, n));
		} else if (!["node_modules", ".git", "claude-state"].includes(e.name)) out.push(...projectFiles(p, depth + 1));
	}
	return out;
}

// One adapter per file: its HOME is the only way to place a user file, and a fresh process keeps
// one file's result from leaking into the next.
async function check(kind, content) {
	const root = mkdtempSync(join(tmpdir(), "st-settings-check-"));
	mkdirSync(join(root, "home/.claude"), { recursive: true });
	mkdirSync(join(root, "cwd/.claude"), { recursive: true });
	const target = join(root, place[kind]);
	writeFileSync(target, content);
	const p = spawn(process.execPath, [entry], {
		cwd: join(root, "cwd"),
		stdio: ["pipe", "pipe", "ignore"],
		detached: true, // its own process group: the Claude Code it starts goes with it on kill

		// Nothing of the caller's environment: no credential, no proxy, no Claude Code variable.
		env: { HOME: join(root, "home"), PATH: process.env.PATH ?? "/usr/bin:/bin", LANG: "C.UTF-8", TMPDIR: root, DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" },
	});
	const pending = new Map();
	let id = 0;
	createInterface({ input: p.stdout }).on("line", (line) => {
		try {
			const m = JSON.parse(line);
			if (m.method === undefined) pending.get(m.id)?.(m);
		} catch {}
	});
	const exited = new Promise((done) => p.on("exit", done));
	p.on("exit", () => {
		for (const done of pending.values()) done({ error: { code: "exit", message: "el adaptador terminó" } });
	});
	const request = (method, params) =>
		Promise.race([
			new Promise((done) => {
				pending.set(++id, done);
				p.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
			}),
			new Promise((done) => setTimeout(() => done({ error: { code: "timeout", message: "sin respuesta en 60 s" } }), 60_000)),
		]);
	try {
		const init = await request("initialize", { protocolVersion: 1, clientCapabilities: {} });
		if (init.error) return { verdict: "error", code: init.error.code, message: init.error.message };
		const r = await request("session/new", { cwd: join(root, "cwd"), mcpServers: [] });
		if (!r.error) {
			await request("session/close", { sessionId: r.result.sessionId });
			return { verdict: "ok" };
		}
		const errors = r.error.data?.settingsErrors;
		if (r.error.code === -32603 && Array.isArray(errors) && errors.length) {
			// Only Claude Code's JSON path and message (types and allowed values, not the file's text), cut short.
			return { verdict: "rejected", errors: errors.map((e) => ({ own: e.file === target, path: e.path ?? "", message: String(e.message ?? "").slice(0, 200) })) };
		}
		return { verdict: "error", code: r.error.code, message: String(r.error.message ?? "").split(root).join("<tmp>").slice(0, 200) };
	} finally {
		// The whole group, then wait: a Claude Code still exiting writes into HOME after an early rm.
		const kill = (sig) => {
			try {
				process.kill(-p.pid, sig);
			} catch {}
		};
		kill("SIGTERM");
		await Promise.race([exited, sleep(5000)]);
		await sleep(500);
		kill("SIGKILL");
		rmSync(root, { recursive: true, force: true });
	}
}

const line = (label, r) =>
	r.verdict === "ok"
		? `OK         ${label}`
		: r.verdict === "rejected"
			? `RECHAZADO  ${label}: ${r.errors.map((e) => `${e.own ? "" : "(otro archivo) "}${e.path || "(archivo)"}: ${e.message}`).join("; ")}`
			: `ERROR      ${label}: ${r.code} ${r.message}`;

console.log(`claude-agent-acp ${pkg.version} · ${runtime}`);
const controls = [
	{ kind: "user", content: "{ roto", want: "rejected", label: "control: usuario, sintaxis rota" },
	{ kind: "project", content: JSON.stringify({ permissions: "nada" }), want: "rejected", label: "control: proyecto, esquema inválido" },
	{ kind: "project", content: "{}", want: "ok", label: "control: proyecto, {}" },
];
let valid = true;
for (const c of controls) {
	const r = await check(c.kind, c.content);
	console.log(line(c.label, r));
	if (r.verdict !== c.want) valid = false;
}
if (!valid) {
	console.log("CORRIDA INVÁLIDA: los controles no dieron lo esperado (¿es la 0.119.0 o posterior?); ningún resultado de abajo vale.");
	process.exit(2);
}
let worst = 0;
for (const f of files) {
	let content;
	try {
		content = readFileSync(f.path);
	} catch (e) {
		console.log(`ERROR      ${f.kind} ${f.path}: no se pudo leer (${e.code})`);
		worst = 2;
		continue;
	}
	const r = await check(f.kind, content);
	console.log(line(`${f.kind} ${f.path}`, r));
	worst = Math.max(worst, r.verdict === "ok" ? 0 : r.verdict === "rejected" ? 1 : 2);
}
console.log(`${files.length} archivo(s); salida ${worst}`);
process.exit(worst);
