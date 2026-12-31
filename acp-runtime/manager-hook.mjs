#!/usr/bin/env node
// PreToolUse hook of the Manager profile (8B, spec-8b §4.3), installed with the
// runner on the read-only runtime mount and named by the runner in the
// session's `_meta` settings (manager.mjs). Usage: manager-hook.mjs <memory dir>
// [<attachments dir>] with Claude Code's hook input (JSON) on stdin.
//
// THIS IS NOT A SECURITY BOUNDARY. It narrows what the model can reach while
// Claude Code honours hooks the way the measured adapter did (LAB N, N′); the
// limits that matter are the backend's, on the session's ST_TOKEN (profile
// denials, authorised reads, sends closed). A new adapter is not trusted until
// the battery runs on it (MANAGER_ADAPTERS in manager.mjs).
//
// Fails closed: exit 0 lets the tool run, ANYTHING else stops it — and Claude
// Code treats an exit other than 2 as a non-blocking error, which would let
// the tool run. So every path, a crash included, ends in exit 2.
// - Bash: only `st <subcommand>` from ALLOWED, as plain words (no shell
//   metacharacter, no expansion), never -f/--file (reads any file and sends
//   it), never --all (brings back archived knowledge, ajustes §6.3), never
//   `send --work`/`--task` (8C: a request is plain text), and `know add` only
//   with -t. `secret` and `shared get` are simply not listed.
//   `page` prints a part of a read st itself kept (bin/st, pageOutput): the
//   way to the rest of a long output without opening tool-results (#1350).
// - Read, Write, Edit: only a regular file inside the memory dir, by its exact
//   real path: no `..`, no link anywhere on the way. The credential and
//   settings.json sit two levels above it (LAB L, M).
// - Read, and only Read, also of a regular file under the attachments dir: what
//   the person attached to a message, downloaded there by the runner with the
//   session's own credential (fetchAttachments). Same real-path check; never
//   Write or Edit there.
// - Any other tool: refused (the session's `tools` lists no other one).
import { existsSync, lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// 8D: `st wait at|list|cancel` (its reminders); never the GitHub waits (`st wait pr|run|deploy|comment`).
// 8C: `send` (a request to a project, the backend decides to whom and when) and `encargos`.
const ALLOWED = new Set(["changes", "overview", "page", "agents", "status", "get", "list", "send", "encargos", "task show", "task tree", "know search", "know show", "know add", "wait at", "wait list", "wait cancel"]);
const FILE_TOOLS = new Set(["Read", "Write", "Edit"]);

/** Plain words of a command, or null when it holds anything a shell would interpret. */
export function words(cmd) {
	// Banned anywhere, quoted or not: expansion and escapes, and a second line.
	if (/[\0\n\r`$\\]/.test(cmd)) return null;
	const out = [];
	let cur = null;
	for (let i = 0; i < cmd.length; ) {
		const c = cmd[i];
		if (c === " " || c === "\t") {
			if (cur !== null) out.push(cur);
			cur = null;
			i++;
		} else if (c === "'" || c === '"') {
			const end = cmd.indexOf(c, i + 1);
			if (end < 0) return null;
			cur = (cur ?? "") + cmd.slice(i + 1, end);
			i = end + 1;
		} else if (/^[\p{L}\p{N}@._,:/+=%-]$/u.test(c)) {
			cur = (cur ?? "") + c;
			i++;
		} else return null; // ; & | < > ( ) { } * ? [ ] ~ # ! and the rest: only quoted
	}
	if (cur !== null) out.push(cur);
	return out;
}

/** Why an `st` command is refused, or null when it may run. */
export function bashRefusal(cmd) {
	if (typeof cmd !== "string") return "sin comando";
	const w = words(cmd.trim());
	if (!w) return "solo palabras simples: sin redirecciones, encadenados, variables ni comodines";
	if (w[0] !== "st") return "solo se permite st";
	const sub = w[1] === "task" || w[1] === "know" || w[1] === "wait" ? `${w[1]} ${w[2] ?? ""}` : (w[1] ?? "");
	if (!ALLOWED.has(sub)) return `st ${sub.trim() || "(nada)"} no está permitido`;
	for (const a of w.slice(2)) {
		if (a.startsWith("-f") || a === "--file" || a.startsWith("--file=")) return "-f no está permitido";
		if (a === "--all") return "--all no está permitido";
		// A request carries no work and no task (the backend refuses them too: manager-plain-send).
		if (sub === "send" && (a === "--work" || a === "--task" || a.startsWith("--work=") || a.startsWith("--task=")))
			return `${a.split("=")[0]} no está permitido`;
	}
	if (sub === "know add" && !w.includes("-t")) return "st know add solo con -t";
	return null;
}

/** Why a file path is refused, or null when it is a regular file (or a new one) inside `dir`. */
export function fileRefusal(file, dir) {
	if (typeof file !== "string" || !path.isAbsolute(file) || file.includes("\0")) return "ruta inválida";
	// Exact: what the tool will open is what is checked (no `..`, `.`, `//`, trailing slash).
	if (path.normalize(file) !== file || file.split("/").some((s) => s === "." || s === "..")) return "ruta no normalizada";
	if (realpathSync(dir) !== dir) return "la carpeta de memoria no es una ruta real";
	if (!file.startsWith(`${dir}/`)) return "fuera de la carpeta de memoria";
	// Every part that exists must be itself, not a link: the deepest existing
	// ancestor resolves to the same path, and the file, if it exists, is a
	// regular file (a link to one outside is refused here).
	let at = file;
	for (;;) {
		let st;
		try {
			st = lstatSync(at);
		} catch (err) {
			if (err.code !== "ENOENT") throw err;
			at = path.dirname(at);
			continue;
		}
		if (realpathSync(at) !== at) return "un enlace en la ruta";
		if (at === file && !st.isFile()) return "no es un archivo";
		if (at !== file && !st.isDirectory()) return "no es una carpeta";
		return null;
	}
}

/** Why the tool call is refused, or null. */
export function refusal(input, dir, attachDir) {
	const tool = input?.tool_name;
	if (tool === "Bash") return bashRefusal(input.tool_input?.command);
	const file = input.tool_input?.file_path;
	// An attachment the runner downloaded: it exists (nothing is created there).
	if (tool === "Read" && attachDir && fileRefusal(file, attachDir) === null && existsSync(file)) return null;
	if (FILE_TOOLS.has(tool)) return fileRefusal(file, dir);
	return `${tool ?? "(sin nombre)"} no está permitida`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
	const deny = (why) => {
		process.stderr.write(`Bloqueado por el perfil del Manager: ${why}`);
		process.exit(2);
	};
	process.on("uncaughtException", (err) => deny(`error del hook: ${err.message}`));
	let s = "";
	process.stdin.setEncoding("utf8");
	process.stdin.on("data", (d) => (s += d));
	process.stdin.on("end", () => {
		const dir = process.argv[2];
		if (!dir) return deny("sin carpeta de memoria");
		const why = refusal(JSON.parse(s), dir, process.argv[3]);
		if (why !== null) return deny(why);
		process.exit(0);
	});
}
