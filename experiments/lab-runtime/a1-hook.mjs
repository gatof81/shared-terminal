#!/usr/bin/env node
// Lab only (#1857): the Manager's PreToolUse hook for arm A1. The same argv,
// stdin and exit codes as acp-runtime/manager-hook.mjs, and its own `refusal`
// for everything but two changes:
// - the st server's tools (mcp__st__<name>, TOOLS of st-mcp.mjs) run: their
//   limits are the server's schema, as the hook's are for `st` by Bash;
// - Bash is refused: A1 has no shell (its `tools` lists none either).
// Memory and attachments go through the real hook unchanged (§5: the same memory).
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { refusal } from "../../acp-runtime/manager-hook.mjs";
import { TOOLS } from "./st-mcp.mjs";

const ST_TOOLS = new Set(Object.keys(TOOLS).map((n) => `mcp__st__${n}`));

export function a1Refusal(input, dir, attachDir) {
	const tool = input?.tool_name;
	if (ST_TOOLS.has(tool)) return null;
	if (tool === "Bash") return "Bash no está permitida";
	return refusal(input, dir, attachDir);
}

const deny = (why) => {
	process.stderr.write(`Bloqueado por el perfil del Manager: ${why}`);
	process.exit(2);
};
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
	process.on("uncaughtException", (err) => deny(`error del hook: ${err.message}`));
	const dir = process.argv[2];
	if (!dir) deny("sin carpeta de memoria");
	const why = a1Refusal(JSON.parse(readFileSync(0, "utf8")), dir, process.argv[3]);
	if (why !== null) deny(why);
	process.exit(0);
}
