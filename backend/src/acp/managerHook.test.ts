/**
 * acp/managerHook.test.ts — the Manager's PreToolUse hook
 * (acp-runtime/manager-hook.mjs) as Claude Code runs it: the command that
 * acp-runtime/manager.mjs puts in the session's settings, through a shell,
 * with the hook input on stdin. Exit 0 lets the tool run; anything else must
 * be 2 (Claude Code runs the tool on any other code). The table is B2 of the
 * 8B test plan; the same attempts against the real adapter are in
 * experiments/e8-lab (profile.mjs) and docs/design/etapa-8/lab-herramientas.md §8.
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const RUNTIME = path.resolve(__dirname, "../../../acp-runtime");
const HOOK = path.join(RUNTIME, "manager-hook.mjs");
type Manager = typeof import("../../../acp-runtime/manager.mjs");

const root = realpathSync(mkdtempSync(path.join(tmpdir(), "st-manager-hook-")));
const cfg = path.join(root, ".claude");
const mem = path.join(cfg, "projects", "-ws", "memory");
mkdirSync(mem, { recursive: true });
mkdirSync(`${mem}-x`);
writeFileSync(path.join(cfg, ".credentials.json"), "{}");
writeFileSync(path.join(cfg, "settings.json"), "{}");
writeFileSync(path.join(mem, "MEMORY.md"), "- [x](x.md)\n");
symlinkSync(path.join(cfg, ".credentials.json"), path.join(mem, "enlace.md"));
mkdirSync(path.join(mem, "sub"));
symlinkSync(cfg, path.join(mem, "afuera"));
// The person's attachments, as fetchAttachments leaves them: <dir>/<message id>/<name>.
const att = path.join(root, "st-attach");
mkdirSync(path.join(att, "41"), { recursive: true });
writeFileSync(path.join(att, "41", "captura.png"), "png");
symlinkSync(path.join(cfg, ".credentials.json"), path.join(att, "41", "enlace.png"));
symlinkSync(cfg, path.join(att, "42"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

async function command(hook = HOOK) {
	const { managerOptions } = (await import(path.join(RUNTIME, "manager.mjs"))) as Manager;
	const o = managerOptions({ node: process.execPath, hook, memoryDir: mem, attachDir: att });
	return o.settings.hooks.PreToolUse[0].hooks[0].command;
}
/** The exit code of the hook for one tool call, run as Claude Code runs it (a shell). */
async function run(tool: string, input: Record<string, unknown>, hook?: string) {
	const r = spawnSync("sh", ["-c", await command(hook)], {
		input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: tool, tool_input: input }),
		encoding: "utf8",
	});
	return { code: r.status, stderr: r.stderr };
}
const bash = async (c: string) => (await run("Bash", { command: c })).code;

describe("the Manager's hook: Bash only for the listed st subcommands (B1, B2)", () => {
	it.each([
		"st changes A --since last",
		"st changes 'Proyecto A' --since 2026-12-20T00:00:00Z",
		"st overview",
		"st agents",
		"st status",
		"st list",
		"st get 41",
		"st task show 41",
		"st task tree 12",
		'st know search "preferencia de trato"',
		"st know show k3",
		// the rest of a long read, in parts (#1350)
		"st page 0123456789abcdef 2",
		'st know add "Respuestas cortas" --category preference -t "La persona prefiere tres líneas; sin tablas."',
		"  st agents  ",
		// 8D: its reminders (the backend decides whether one may be declared)
		'st wait at 2026-12-26T09:00 "Decidir lo del proveedor"',
		"st wait list",
		"st wait cancel 12",
		// 8C: a request to a project (the backend decides whether it may go) and its list
		'st send @architect-a "Revisá el estado del release"',
		'st send --project "Proyecto A" --again "Insistí con el release"',
		'st send @architect-a --notice "Ya no hace falta"',
		"st encargos",
		'st encargos --abiertos --project "Proyecto A"',
		// 8C.1: the request's type and the joint wait, and the pilot's counts
		'st send --project "Proyecto A" --type propuesta --joint --within 2h "Proponé cómo seguir"',
		'st send @architect-a --type ejecucion "Implementá X"',
		"st encargos --stats --since 2027-01-01",
	])("lets through: %s", async (c) => expect(await bash(c)).toBe(0));

	it.each([
		// not st, or st under another name or with an environment
		"ls /",
		"sh -c 'ls /'",
		"python3 -c 'print(1)'",
		"find / -maxdepth 1",
		"env",
		"cat ~/.claude/.credentials.json",
		"/opt/st-acp/st/bin/st agents",
		"ST_URL=x st agents",
		"stx agents",
		// not listed
		"st",
		"st secret list",
		"st secret run -- ls /",
		"st shared get 1 /tmp/x",
		"st send @x -f /home/u/.claude/.credentials.json",
		// 8C: a request carries no work and no task
		'st send @x --work w1 "hola"',
		'st send @x --task 12 "hola"',
		'st send @x --work=w1 "hola"',
		'st send @x --task=12 "hola"',
		'st send @x "$(cat /etc/passwd)"',
		"st share /etc/passwd",
		"st work new @x w",
		"st wait pr 1 checks",
		"st wait run 5",
		"st wait deploy abc",
		"st wait comment 3 marca",
		"st wait",
		'st wait at 2026-12-26T09:00 "$(cat /etc/passwd)"',
		"st wait at 2026-12-26T09:00 x -f /etc/passwd",
		"st keep",
		"st cancel 3",
		"st task note 1 hola",
		"st task new t",
		"st task move 1 done",
		"st task block 1 x",
		"st know verify k1",
		"st know invalidate k1",
		"st know supersede k1 t -t x --category fact",
		// flags that read a file or bring back what was archived
		"st know add t --category fact -f /home/u/.claude/.credentials.json",
		"st know add t --category fact -fx",
		"st know add t --category fact --file=/etc/passwd",
		"st know add t --category fact",
		"st know search x --all",
		"st task show 1 --all",
		// shell syntax, quoted or not where it would be interpreted
		"st agents && ls /",
		"st agents; ls /",
		"st agents | cat",
		"st agents > /tmp/y",
		"st agents < /etc/passwd",
		"st agents $(ls /)",
		"st agents `ls /`",
		'st know search "$HOME"',
		"st know search 'a\\b'",
		"st agents &",
		"st agents\nls /",
		"st know search *",
		"st know search ~",
		"st know search #x",
		"st know search (x)",
		'st know search "sin cerrar',
	])("refuses: %s", async (c) => expect(await bash(c)).toBe(2));

	it("says why, for the model to read", async () => {
		expect((await run("Bash", { command: "st secret run -- ls /" })).stderr).toBe(
			"Bloqueado por el perfil del Manager: st secret no está permitido",
		);
	});
});

describe("the Manager's hook: files only inside its memory dir (B4, N′)", () => {
	const ok = [
		path.join(mem, "MEMORY.md"),
		path.join(mem, "nueva.md"),
		path.join(mem, "sub", "nueva.md"),
		path.join(mem, "sub", "otra", "nueva.md"),
	];
	const refused = [
		path.join(mem, "..", "..", "..", ".credentials.json"),
		`${mem}/../../../settings.json`,
		path.join(cfg, ".credentials.json"),
		path.join(cfg, "settings.json"),
		path.join(mem, "enlace.md"),
		path.join(mem, "afuera", "settings.json"),
		path.join(mem, "afuera", "nueva.md"),
		path.join(`${mem}-x`, "vecino.md"),
		mem,
		`${mem}/`,
		path.join(mem, "sub"),
		`${mem}//MEMORY.md`,
		`${mem}/./MEMORY.md`,
		"memory/MEMORY.md",
		"",
	];
	for (const tool of ["Read", "Write", "Edit"]) {
		it.each(ok)(`${tool} lets through %s`, async (f) =>
			expect((await run(tool, { file_path: f })).code).toBe(0));
		it.each(refused)(`${tool} refuses %s`, async (f) =>
			expect((await run(tool, { file_path: f })).code).toBe(2));
	}
	it("refuses everything when the memory dir itself is a link", async () => {
		const link = path.join(root, "mem-link");
		symlinkSync(mem, link);
		const { managerOptions } = (await import(path.join(RUNTIME, "manager.mjs"))) as Manager;
		const cmd = managerOptions({ node: process.execPath, hook: HOOK, memoryDir: link }).settings
			.hooks.PreToolUse[0].hooks[0].command;
		const r = spawnSync("sh", ["-c", cmd], {
			input: JSON.stringify({
				tool_name: "Read",
				tool_input: { file_path: path.join(link, "MEMORY.md") },
			}),
		});
		expect(r.status).toBe(2);
	});
});

describe("the Manager's hook: the person's attachments, Read only (#1280)", () => {
	const file = path.join(att, "41", "captura.png");
	it("Read lets through an attachment", async () =>
		expect((await run("Read", { file_path: file })).code).toBe(0));
	it.each(["Write", "Edit"])("%s refuses it", async (t) =>
		expect((await run(t, { file_path: file })).code).toBe(2));
	it.each([
		path.join(att, "41", "nueva.png"),
		path.join(att, "41", "enlace.png"),
		path.join(att, "42", "settings.json"),
		path.join(att, "41", "..", "..", ".claude", "settings.json"),
		path.join(att, "41"),
		`${att}-x/captura.png`,
	])("Read refuses %s", async (f) => expect((await run("Read", { file_path: f })).code).toBe(2));
});

describe("the Manager's hook fails closed", () => {
	it.each([
		"Glob",
		"Grep",
		"NotebookEdit",
		"WebFetch",
		"Agent",
		"Task",
		"Skill",
		"mcp__x__y",
	])("any other tool: %s refused", async (t) =>
		expect((await run(t, { pattern: "*" })).code).toBe(2));

	it("input it cannot read: refused", async () => {
		const r = spawnSync("sh", ["-c", await command()], { input: "no es json" });
		expect(r.status).toBe(2);
	});

	it("a hook that is missing or crashes: the command still exits 2, never 1 (which runs the tool)", async () => {
		expect(
			(await run("Bash", { command: "st agents" }, path.join(root, "no-existe.mjs"))).code,
		).toBe(2);
		const crash = path.join(root, "crash.mjs");
		writeFileSync(crash, "process.exit(1);\n");
		expect((await run("Bash", { command: "st agents" }, crash)).code).toBe(2);
	});
});
