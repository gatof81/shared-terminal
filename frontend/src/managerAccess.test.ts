// Acceso's two lists against the Manager's profile as the runner applies it
// (8B.1-b §2, §7): the tools of its session (acp-runtime/manager.mjs) and the
// `st` subcommands its PreToolUse hook lets through (manager-hook.mjs) — the
// same modules the runner loads, read here, not a copy. Every line says what
// in the profile backs it; every tool and command of the profile is said by
// some «puede» line. A command added to the hook, or a tool to the session,
// with no line here fails; so does a «no puede» whose probe gets through.
//
// What the hook cannot express (the project a read names, whom a send may reach, a secret)
// the backend refuses on the Manager's ST_TOKEN; those are pinned in
// backend/src/acp/manager8b.sqlite.test.ts, named on each line below.

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ACCESS_CAN, ACCESS_CANNOT } from "./managerWords.js";

const RUNTIME = path.resolve(__dirname, "../../acp-runtime");
type Refusal = string | null;
interface Hook {
	bashRefusal(cmd: string): Refusal;
	refusal(
		input: { tool_name: string; tool_input: Record<string, unknown> },
		dir: string,
		attachDir?: string,
	): Refusal;
}
interface Profile {
	managerOptions(o: { node: string; hook: string; memoryDir: string; attachDir: string }): {
		tools: string[];
	};
}
// The runner's own modules, loaded by Node as the runner loads them (plain
// JS: typed here by what is used). `require` of an ES module (Node ≥ 22.12):
// Vite does not resolve a computed specifier outside the frontend, and a
// literal one would need declarations for the .mjs.
const runtime = createRequire(__filename);
const hook = runtime(path.join(RUNTIME, "manager-hook.mjs")) as Hook;
const { managerOptions } = runtime(path.join(RUNTIME, "manager.mjs")) as Profile;

/** The hook's list, as written in it; each entry is then checked by its behaviour. */
const ALLOWED = (() => {
	const src = readFileSync(path.join(RUNTIME, "manager-hook.mjs"), "utf8");
	const m = /const ALLOWED = new Set\(\[([^\]]*)\]\)/.exec(src);
	if (!m) throw new Error("manager-hook.mjs: no ALLOWED set");
	return [...m[1]!.matchAll(/"([^"]+)"/g)].map((x) => x[1]!);
})();

const root = realpathSync(mkdtempSync(path.join(tmpdir(), "st-manager-access-")));
const claude = path.join(root, ".claude");
const memory = path.join(claude, "projects", "-ws", "memory");
mkdirSync(memory, { recursive: true });
afterAll(() => rmSync(root, { recursive: true, force: true }));
const TOOLS = managerOptions({
	node: process.execPath,
	hook: path.join(RUNTIME, "manager-hook.mjs"),
	memoryDir: memory,
	attachDir: path.join(root, "attach"),
}).tools;

const file = (tool: string, p: string) =>
	hook.refusal({ tool_name: tool, tool_input: { file_path: p } }, memory);

/**
 * What each «puede» line stands on: the `st` subcommands and the tools it
 * says. Together they must be the whole profile.
 */
const CAN: Record<(typeof ACCESS_CAN)[number], { st: string[]; tools: string[] }> = {
	"Leer los proyectos que marcaste arriba: sus tareas, temas, conocimiento e historial.": {
		// `page`: the rest of a long read; `status`, `agents`: who is in them.
		st: [
			"changes",
			"overview",
			"page",
			"agents",
			"status",
			"get",
			"list",
			"task show",
			"task tree",
			"know search",
			"know show",
		],
		tools: ["Bash"],
	},
	"Anotar en su propio espacio lo que te sirve recordar.": { st: ["know add"], tools: ["Bash"] },
	"Recordar lo que le decís sobre cómo preferís las cosas.": {
		st: [],
		tools: ["Read", "Write", "Edit"],
	},
	// 8C: a request to a project; the backend decides whether it may go (list, asking on,
	// the person's own message) — manager8c.sqlite.test.ts.
	"Encargarle consultas y pedidos de propuesta a un proyecto que habilitaste, solo cuando vos se lo pedís: ves el texto exacto que manda.":
		{
			st: ["send", "encargos"],
			tools: ["Bash"],
		},
	// The same `st send --type ejecucion`: the server makes it a draft (8C.1 T5).
	"Pedirle que haga algo, solo en un proyecto con «También encarga ejecución» y después de que lo autorices.":
		{ st: [], tools: ["Bash"] },
	"Avisarte por su cuenta, solo si lo encendiste en Avisos ›": {
		st: ["wait at", "wait list", "wait cancel"],
		tools: ["Bash"],
	},
};

describe("Acceso says what the Manager's profile allows (8B.1-b §2, §7)", () => {
	it("reads the hook's list (every entry of it runs)", () => {
		expect(ALLOWED.length).toBeGreaterThan(0);
		for (const sub of ALLOWED) {
			const cmd = sub === "know add" ? 'st know add "t" -t "x"' : `st ${sub} 1`;
			expect(hook.bashRefusal(cmd), cmd).toBeNull();
		}
	});

	it("every «puede» line stands on the profile, and the profile has nothing more", () => {
		expect(Object.keys(CAN)).toEqual([...ACCESS_CAN]);
		const st = Object.values(CAN).flatMap((c) => c.st);
		const tools = new Set(Object.values(CAN).flatMap((c) => c.tools));
		for (const sub of st) expect(ALLOWED, `st ${sub}`).toContain(sub);
		// A command or a tool added to the profile and not said in Acceso fails here.
		expect([...st].sort()).toEqual([...ALLOWED].sort());
		expect([...tools].sort()).toEqual([...TOOLS].sort());
		// «Recordar»: its own memory, and only there.
		for (const t of ["Read", "Write", "Edit"])
			expect(file(t, path.join(memory, "prefiere-listas.md")), t).toBeNull();
		// «Anotar»: only as a text (st know add -t; the backend keeps it in its space).
		expect(hook.bashRefusal('st know add "t" -f nota.md')).not.toBeNull();
	});

	it("every «no puede» line is refused, by the hook where it can say it and by the server always", () => {
		const NOT: Record<(typeof ACCESS_CANNOT)[number], () => Refusal[]> = {
			// Server: N3 / N4 («reading A gives no writing in A»).
			"Escribir en un proyecto, salvo el encargo que le pediste.": () => [
				hook.bashRefusal("st task new A -t x"),
				hook.bashRefusal("st task note 1 x"),
				hook.bashRefusal("st task done 1"),
				hook.bashRefusal("st work new @developer 1"),
				file("Write", path.join(root, "ws", "README.md")),
			],
			// 8C: a request is plain text. Server: N3 of spec-8c (manager-plain-send).
			"Encargar algo por su cuenta, ni darle a un agente una tarea, un trabajo o un archivo.":
				() => [
					hook.bashRefusal('st send @developer --task 12 "hola"'),
					hook.bashRefusal('st send @developer --work w1 "hola"'),
					hook.bashRefusal("st send @developer -f nota.md"),
				],
			// Server only: an ejecución is a draft in T and only the person's
			// credential confirms it — manager8c.sqlite.test.ts T4–T7.
			"Mandar un pedido de ejecución sin tu autorización.": () => [],
			// Server: N1 (secret names or values → 404 by profile).
			"Leer secretos.": () => [
				hook.bashRefusal("st secret list"),
				hook.bashRefusal("st secret run -- env"),
				hook.bashRefusal("env"),
				file("Read", path.join(claude, ".credentials.json")),
			],
			// Server only: the reads take the project from its ST_TOKEN's
			// authorisations — L1–L6, S3, S5 (unauthorised or revoked → 404).
			// The hook lets `--project` through; what it adds is no other way in.
			"Leer un proyecto que no marcaste.": () => [
				hook.bashRefusal("st know search x --all"),
				hook.bashRefusal("st shared get 1"),
				file("Read", path.join(root, "ws", "README.md")),
			],
			// Server: 8B.1-a profile (an agent's ST_TOKEN gets 403 on its profile
			// routes) and N7 (the person's Manager routes are owner-only).
			"Cambiar sus propios permisos, su nombre o su personalidad.": () => [
				file("Edit", path.join(claude, "settings.json")),
				file("Write", path.join(claude, "CLAUDE.md")),
				hook.bashRefusal("st task show 1 > /tmp/x"),
			],
		};
		expect(Object.keys(NOT)).toEqual([...ACCESS_CANNOT]);
		for (const [line, probes] of Object.entries(NOT))
			for (const [i, why] of probes().entries()) expect(why, `${line} #${i}`).not.toBeNull();
		// No tool beyond the four: a fetch, a search or an agent of its own is not there.
		for (const t of ["WebFetch", "WebSearch", "Task", "NotebookEdit"]) {
			expect(TOOLS).not.toContain(t);
			expect(hook.refusal({ tool_name: t, tool_input: {} }, memory)).not.toBeNull();
		}
	});
});
