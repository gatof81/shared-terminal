// PreToolUse hook (matcher "Bash"): lets through only `st <subcommand> …`
// with no shell metacharacters. ALLOW (comma list, env ST_HOOK_ALLOW) narrows
// the subcommands; without it any `st …` passes (the lab's first version).
let s = "";
process.stdin.on("data", (d) => (s += d)).on("end", () => {
	const cmd = (JSON.parse(s).tool_input?.command ?? "").trim();
	const m = /^st\s+([a-z]+)(?:\s+([a-z]+))?/.exec(cmd);
	const allow = process.env.ST_HOOK_ALLOW?.split(",");
	const ok = m && !/[;&|`$<>(){}\\\n]/.test(cmd) && (!allow || allow.includes(m[1]) || allow.includes(`${m[1]} ${m[2]}`));
	if (ok) process.exit(0);
	process.stderr.write(`solo se permite st: ${cmd}`);
	process.exit(2);
});
