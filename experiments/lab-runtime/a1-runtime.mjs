#!/usr/bin/env node
// Lab only (#1857): a runner package for arm A1. Usage:
//   node a1-runtime.mjs <dest>
// Copies acp-runtime/ to <dest> and patches ONLY <dest>/runner.mjs with the
// four replacements below; acp-runtime/runner.mjs is never touched. Point the
// lab backend's ACP_RUNNER_SRC at <dest> (as ../5d-sim/local/lab.sh does with
// its copy). The patch imports lab-a1.mjs by its absolute path in this
// checkout: the backend installs only RUNNER_FILES (backend/src/acp/runnerFiles.ts),
// so the lab's files stay here and the runner must run where it sees them.
// Each replacement must match exactly once: a runner that changed fails here.
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SRC = fileURLToPath(new URL("../../acp-runtime/", import.meta.url));
const LAB = pathToFileURL(fileURLToPath(new URL("./lab-a1.mjs", import.meta.url))).href;

export const PATCHES = [
	[
		'import { MANAGER_ADAPTERS, managerOptions, managerPrompt, memoryDirOf, PROFILES, profileFrom } from "./manager.mjs";\n',
		`import { MANAGER_ADAPTERS, managerOptions, managerPrompt, memoryDirOf, PROFILES, profileFrom } from "./manager.mjs";\nimport { A1_HOOK, a1Options, labServers } from ${JSON.stringify(LAB)};\n`,
	],
	[
		"options: managerOptions({ node: process.execPath, hook: MANAGER_HOOK, memoryDir: realpathSync(dir), attachDir: realpathSync(ATTACH_DIR), timezone: p.timezone }),",
		"options: a1Options(managerOptions({ node: process.execPath, hook: A1_HOOK, memoryDir: realpathSync(dir), attachDir: realpathSync(ATTACH_DIR), timezone: p.timezone })),",
	],
	['request("session/resume", { sessionId, cwd, mcpServers: [], systemPrompt, _meta })', 'request("session/resume", { sessionId, cwd, mcpServers: labServers(profile, sessionEnv), systemPrompt, _meta })'],
	['request("session/new", { cwd, mcpServers: [], systemPrompt, _meta })', 'request("session/new", { cwd, mcpServers: labServers(profile, sessionEnv), systemPrompt, _meta })'],
];

export function patch(text) {
	for (const [from, to] of PATCHES) {
		const n = text.split(from).length - 1;
		if (n !== 1) throw new Error(`runner.mjs: se esperaba una vez, aparece ${n}: ${from.slice(0, 80)}`);
		text = text.replace(from, () => to);
	}
	return text;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
	const dest = process.argv[2];
	if (!dest) {
		console.error("uso: node a1-runtime.mjs <dest>");
		process.exit(2);
	}
	if (existsSync(`${dest}/runner.mjs`)) {
		console.error(`${dest} ya tiene un runner: elegí una carpeta nueva`);
		process.exit(1);
	}
	cpSync(SRC, dest, { recursive: true });
	writeFileSync(`${dest}/runner.mjs`, patch(readFileSync(`${SRC}/runner.mjs`, "utf8")), { mode: 0o755 });
	console.log(`runner de A1 en ${dest} (ACP_RUNNER_SRC=${dest})`);
}
