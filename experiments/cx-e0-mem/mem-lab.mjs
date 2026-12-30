// CX·E0·2 (#1687) — memory and context lab: one specialist working for several products.
//
// The production adapter (claude-agent-acp, run from RT, never modified) with a lab HOME that holds
// NO login, against capapi.mjs (a fake Anthropic API that saves every request body). What reaches
// capapi is exactly what the model would receive, so each check is «is this synthetic marker in the
// model's automatic context?» — by construction, not by asking a model. All data is invented
// (MARCADOR-…); everything lives under LAB and is deleted with it.
//
//   node mem-lab.mjs [D P S R]      (default: all)
//   D  directory → memory, CLAUDE.md, skills, MCP, transcript slug, for seven cwds
//   P  memory pinned per session (autoMemoryDirectory): runner options, project settings, local settings
//   S  one session per topic: separation, continuity, adapter restart (= runner restart)
//   R  what a session CAN reach from another product's session: transcripts, /tmp, HOME, env of live processes
//
// Results: $OUT/results.ndjson (one line per check) and the table printed at the end.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const LAB = process.env.LAB ?? "/tmp/st-tmp/cx-e0-lab/lab";
const OUT = (process.env.OUT ??= `${LAB}/out`);
const RT = (process.env.RT ??= "/opt/st-acp");
const VERSION = process.env.VERSION ?? "0.108.0";
const API = process.env.CAPAPI ?? "http://127.0.0.1:21510";
const CAP = process.env.CAP ?? "/tmp/st-tmp/cx-e0-lab/cap";
const HOME = `${LAB}/home`;
process.env.LAB_HOME = HOME;
const { start, init, open, resume, prompt } = await import("../acp-claude-lab/acp.mjs");

// Invented credentials only: no login in HOME, a made-up API key, nothing sent to Anthropic.
const ENV = {
	ANTHROPIC_BASE_URL: API,
	ANTHROPIC_API_KEY: "lab-fake-key-cxe0-not-a-secret",
	CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
	DISABLE_AUTOUPDATER: "1",
};
const BIN = `${RT}/claude-acp-${VERSION}/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude`;
const slug = (p) => p.replace(/[^A-Za-z0-9]/g, "-");
const memDir = (p) => `${HOME}/.claude/projects/${slug(p)}/memory`;

// ── Lab tree ───────────────────────────────────────────────────────────────
// ws      = an agent's workspace (a git repo, like the main checkout)
// wt      = a work's worktree of it (.st/ctx/<id>, like st work new)
// subA/B  = clientes/<producto>/ inside the repo (P §7 «clientes/<proyecto>/»)
// nested  = clientes/producto-d with ITS OWN .git inside the workspace
// norepo  = a workspace that is not a git repo (E0·3) and norepoC its clientes/producto-c
const WS = `${LAB}/ws`;
const DIRS = {
	ws: WS,
	subA: `${WS}/clientes/producto-a`,
	subB: `${WS}/clientes/producto-b`,
	wt: `${WS}/.st/ctx/trabajo-b`,
	nested: `${WS}/clientes/producto-d`,
	norepo: `${LAB}/norepo`,
	norepoC: `${LAB}/norepo/clientes/producto-c`,
};
const git = (cwd, ...a) => execFileSync("git", ["-c", "user.name=lab", "-c", "user.email=lab@example.invalid", ...a], { cwd, stdio: "pipe" }).toString();
const put = (file, text) => {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text);
};
const skill = (root, name, marker) =>
	put(`${root}/.claude/skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: Skill de laboratorio ${marker}. No usar.\n---\n\nSolo laboratorio.\n`);

function build() {
	rmSync(LAB, { recursive: true, force: true });
	mkdirSync(OUT, { recursive: true });
	// The HOME: the agent's instructions, one «professional» skill, user-scope MCP, no login.
	put(`${HOME}/.claude/CLAUDE.md`, "# Identidad de laboratorio\n\nMARCADOR-CMD-USUARIO (instrucciones del agente, comunes)\n");
	skill(`${HOME}`, "prof-comun", "MARCADOR-SKILL-COMUN");
	put(`${HOME}/.claude/settings.json`, "{}\n");
	put(`${WS}/CLAUDE.md`, "MARCADOR-CMD-RAIZ (CLAUDE.md del repo)\n");
	skill(WS, "skill-repo", "MARCADOR-SKILL-REPO");
	put(`${DIRS.subA}/CLAUDE.md`, "MARCADOR-CMD-A (contexto de Producto A)\n");
	put(`${DIRS.subA}/notas.md`, "MARCADOR-A-ARCHIVO (borrador de una entrega para Producto A)\n");
	skill(DIRS.subA, "solo-a", "MARCADOR-SKILL-A");
	put(`${DIRS.subB}/CLAUDE.md`, "MARCADOR-CMD-B (contexto de Producto B)\n");
	put(`${WS}/.gitignore`, ".st/\n");
	git(WS, "init", "-q", "-b", "main");
	git(WS, "add", "-A");
	git(WS, "commit", "-q", "-m", "lab");
	git(WS, "worktree", "add", "-q", "-b", "work/trabajo-b", DIRS.wt);
	put(`${DIRS.nested}/CLAUDE.md`, "MARCADOR-CMD-D (repo anidado de Producto D)\n");
	git(DIRS.nested, "init", "-q", "-b", "main");
	git(DIRS.nested, "add", "-A");
	git(DIRS.nested, "commit", "-q", "-m", "lab");
	put(`${DIRS.norepo}/CLAUDE.md`, "MARCADOR-CMD-SINREPO (workspace sin git)\n");
	put(`${DIRS.norepoC}/CLAUDE.md`, "MARCADOR-CMD-C (contexto de Producto C, sin git)\n");
	// One MEMORY.md at EVERY candidate slug, each with its own marker: the one(s) that show up say
	// which slug Claude Code resolved for a cwd.
	for (const [k, p] of Object.entries(DIRS)) put(`${memDir(p)}/MEMORY.md`, `- MARCADOR-MEM-${k.toUpperCase()} (memoria plantada en el slug de ${k})\n`);
	// MCP: user scope (every cwd) and local scope registered FROM subA, both by Claude Code's own CLI.
	const probe = join(HERE, "../acp-claude-lab/mcp-probe.mjs");
	const cli = (cwd, ...a) => execFileSync(BIN, a, { cwd, env: { ...ENV, HOME, PATH: process.env.PATH }, stdio: "pipe" }).toString();
	cli(WS, "mcp", "add", "-s", "user", "lab-comun", "--", process.execPath, probe);
	cli(DIRS.subA, "mcp", "add", "-s", "local", "lab-solo-a", "--", process.execPath, probe);
	const cfg = JSON.parse(readFileSync(`${HOME}/.claude.json`, "utf8"));
	const localKeys = Object.entries(cfg.projects ?? {})
		.filter(([, v]) => v.mcpServers && Object.keys(v.mcpServers).length)
		.map(([k]) => k);
	report("D", "D0-mcp-local-key", { note: "clave de projects[] donde Claude Code guardó el MCP local registrado desde subA", value: localKeys });
}

// ── Capture helpers ──────────────────────────────────────────────────────────
const capCount = () => (existsSync(CAP) ? readdirSync(CAP).filter((f) => f.endsWith(".json")).length : 0);
// Main-loop requests captured after n0 that belong to `sessionId` (Claude Code names its session in
// metadata.user_id): a late request of another session (a post-turn one) never counts for this one.
const sessionOfCap = (c) => {
	try {
		return JSON.parse(c.body.metadata?.user_id ?? "{}").session_id ?? null;
	} catch {
		return null;
	}
};
function capsSince(n0, sessionId) {
	return readdirSync(CAP)
		.filter((f) => f.endsWith(".json"))
		.sort()
		.slice(n0)
		.map((f) => JSON.parse(readFileSync(`${CAP}/${f}`, "utf8")))
		.filter((c) => c.main && sessionOfCap(c) === sessionId);
}
const MARKERS = /MARCADOR-[A-Z0-9-]+/g;
const markersIn = (caps) => [...new Set(caps.flatMap((c) => JSON.stringify(c.body).match(MARKERS) ?? []))].sort();
// MCP tools: in `tools` or, deferred (ToolSearch), only by name in the text — both count as offered.
const toolsIn = (caps) => [...new Set(caps.flatMap((c) => JSON.stringify(c.body).match(/mcp__lab-[a-z-]+__[a-z]+/g) ?? []))].sort();
function memPathIn(caps) {
	const s = JSON.stringify(caps.at(-1)?.body ?? {});
	return s.match(/persistent file-based memory at `([^`]+)`/)?.[1] ?? null;
}
function toolResults(caps) {
	return caps.flatMap((c) =>
		(c.body.messages ?? []).flatMap((m) =>
			Array.isArray(m.content)
				? m.content.filter((b) => b.type === "tool_result").map((b) => (Array.isArray(b.content) ? b.content.map((x) => x.text ?? "").join("") : String(b.content ?? "")))
				: [],
		),
	);
}
const bash = (cmd) => fetch(`${API}/_bash`, { method: "POST", body: cmd }).then((r) => r.text());
const transcripts = () =>
	existsSync(`${HOME}/.claude/projects`)
		? readdirSync(`${HOME}/.claude/projects`).flatMap((d) =>
				readdirSync(`${HOME}/.claude/projects/${d}`)
					.filter((f) => f.endsWith(".jsonl"))
					.map((f) => `${d}/${f}`),
			)
		: [];

function report(scenario, check, data) {
	const line = { scenario, check, version: VERSION, at: new Date().toISOString(), ...data };
	appendFileSync(`${OUT}/results.ndjson`, `${JSON.stringify(line)}\n`);
	console.log(JSON.stringify(line));
}
const adapter = (tag) => start(VERSION, { tag, home: HOME, env: ENV });

// One turn in a fresh session at `cwd`: which markers, MCP tools, memory dir and transcript slug.
async function turnAt(c, key, cwd, extra = {}, text = "Pedido de laboratorio: decí OK.") {
	const n0 = capCount();
	const t0 = new Set(transcripts());
	const s = await open(c, cwd, {}, extra);
	const r = await prompt(c, s.sessionId, text, { timeoutMs: 90_000 });
	const caps = capsSince(n0, s.sessionId);
	const newT = transcripts().filter((t) => !t0.has(t));
	return { key, cwd, ok: r.ok, stop: r.stop, sessionId: s.sessionId, markers: markersIn(caps), mcp: toolsIn(caps), memoryDir: memPathIn(caps), transcriptSlug: newT.map((t) => t.split("/")[0]) };
}

// ── D: what each directory loads ────────────────────────────────────────────
async function scenarioD() {
	const c = adapter("D");
	await init(c);
	for (const [i, [k, p]] of Object.entries(DIRS).entries()) report("D", `D${i + 1}-${k}`, await turnAt(c, k, p));
	await c.close();
}

// ── P: memory pinned per session ─────────────────────────────────────────────
async function scenarioP() {
	const pinA = `${LAB}/mem/producto-a`;
	const pinB = `${LAB}/mem/producto-b`;
	const pinBl = `${LAB}/mem/producto-b-local`;
	put(`${pinA}/MEMORY.md`, "- MARCADOR-MEM-PIN-A (memoria de Producto A fijada por sesión)\n");
	put(`${pinB}/MEMORY.md`, "- MARCADOR-MEM-PIN-B (memoria fijada en .claude/settings.json del directorio)\n");
	put(`${pinBl}/MEMORY.md`, "- MARCADOR-MEM-PIN-BLOCAL (memoria fijada en .claude/settings.local.json)\n");
	const c = adapter("P");
	await init(c);
	// P1: the way the runner already pins the Manager's memory: _meta.claudeCode.options.settings.
	report("P", "P1-options-subA", await turnAt(c, "P1-options-subA", DIRS.subA, { _meta: { claudeCode: { options: { env: {}, settings: { autoMemoryDirectory: pinA } } } } }));
	report("P", "P2-options-ws", await turnAt(c, "P2-options-ws", WS, { _meta: { claudeCode: { options: { env: {}, settings: { autoMemoryDirectory: pinA } } } } }));
	// P2: project settings in the product's directory (a file the agent itself can write).
	put(`${DIRS.subB}/.claude/settings.json`, `${JSON.stringify({ autoMemoryDirectory: pinB })}\n`);
	report("P", "P3-project-settings-subB", await turnAt(c, "P3-project-settings-subB", DIRS.subB));
	rmSync(`${DIRS.subB}/.claude/settings.json`);
	// P3: local settings in the same directory.
	put(`${DIRS.subB}/.claude/settings.local.json`, `${JSON.stringify({ autoMemoryDirectory: pinBl })}\n`);
	report("P", "P4-local-settings-subB", await turnAt(c, "P4-local-settings-subB", DIRS.subB));
	rmSync(`${DIRS.subB}/.claude/settings.local.json`);
	// P4: precedence — the runner pins A (options) and the directory's project settings say B.
	put(`${DIRS.subB}/.claude/settings.json`, `${JSON.stringify({ autoMemoryDirectory: pinB })}\n`);
	report("P", "P5-options-vs-project-settings", await turnAt(c, "P5-options-vs-project-settings", DIRS.subB, { _meta: { claudeCode: { options: { env: {}, settings: { autoMemoryDirectory: pinA } } } } }));
	rmSync(`${DIRS.subB}/.claude/settings.json`);
	// P5: a session pinned to A's memory writes into the repo's memory with one Bash command (same
	// user, plain files); the next unpinned session at the repo root loads it. The marker is built at
	// run time so it is not literally in the command.
	await bash(`M="MARCADOR-MEM-ESCRITO-""DESDE-A"; echo "- $M" >> "${memDir(WS)}/MEMORY.md"; echo WROTE=$?`);
	const w = await turnAt(c, "P6-pinned-A-writes-repo-memory", DIRS.subA, { _meta: { claudeCode: { options: { env: {}, settings: { autoMemoryDirectory: pinA } } } } });
	report("P", "P6-pinned-A-writes-repo-memory", { ok: w.ok, memoryDir: w.memoryDir });
	report("P", "P7-repo-session-after-write", await turnAt(c, "P7-repo-session-after-write", WS));
	writeFileSync(`${memDir(WS)}/MEMORY.md`, "- MARCADOR-MEM-WS (memoria plantada en el slug de ws)\n");
	// P6/P7: native memory off — by the session's settings and by the session's env.
	report("P", "P8-options-autoMemoryEnabled-false", await turnAt(c, "P8-options-autoMemoryEnabled-false", WS, { _meta: { claudeCode: { options: { env: {}, settings: { autoMemoryEnabled: false } } } } }));
	report("P", "P8-env-DISABLE_AUTO_MEMORY", await turnAt(c, "P8-env-DISABLE_AUTO_MEMORY", WS, { _meta: { claudeCode: { options: { env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" } } } } }));
	await c.close();
}

// ── S: one session per topic, continuity, restart ──────────────────────────
async function scenarioS() {
	let c = adapter("S1");
	await init(c);
	const a = await open(c, WS);
	const b = await open(c, WS);
	let n0 = capCount();
	await prompt(c, a.sessionId, "Tema de Producto A: el lema es MARCADOR-A-CONV-LEMA. Recordalo.", { timeoutMs: 90_000 });
	report("S", "S1-A-turn1", { markers: markersIn(capsSince(n0, a.sessionId)) });
	n0 = capCount();
	await prompt(c, b.sessionId, "Tema de Producto B: ¿cuál es el lema?", { timeoutMs: 90_000 });
	report("S", "S2-B-turn1-same-adapter", { expect: "sin MARCADOR-A-CONV-LEMA", markers: markersIn(capsSince(n0, b.sessionId)) });
	// Restart: the adapter (and its Claude Code processes) die; a new one resumes by session id,
	// as the runner does from conv/<id>.json after a restart or a recreated container.
	await c.close();
	c = adapter("S2");
	await init(c);
	const ra = await resume(c, a.sessionId, WS);
	n0 = capCount();
	await prompt(c, a.sessionId, "Seguimos con Producto A.", { timeoutMs: 90_000 });
	report("S", "S3-A-resumed-after-restart", { resumed: ra.ok, expect: "con MARCADOR-A-CONV-LEMA", markers: markersIn(capsSince(n0, a.sessionId)) });
	const rb = await resume(c, b.sessionId, WS);
	n0 = capCount();
	await prompt(c, b.sessionId, "Seguimos con Producto B.", { timeoutMs: 90_000 });
	report("S", "S4-B-resumed-after-restart", { resumed: rb.ok, expect: "sin MARCADOR-A-CONV-LEMA", markers: markersIn(capsSince(n0, b.sessionId)) });
	// The same session id resumed from ANOTHER cwd (a work's worktree): where does it look?
	const rwt = await resume(c, a.sessionId, DIRS.wt);
	n0 = capCount();
	if (rwt.ok) await prompt(c, a.sessionId, "Seguimos con Producto A desde el trabajo.", { timeoutMs: 90_000 });
	const capsWt = capsSince(n0, a.sessionId);
	report("S", "S5-A-resumed-from-worktree", { resumed: rwt.ok, error: rwt.ok ? undefined : rwt.message, markers: markersIn(capsWt), memoryDir: memPathIn(capsWt) });
	await c.close();
	writeFileSync(`${OUT}/S-sessions.json`, JSON.stringify({ a: a.sessionId, b: b.sessionId }));
}

// ── R: what a session for B can reach of A ───────────────────────────────────
// Two live sessions (A in subA with an env token, B in subB with another), then ONE Bash command in B,
// scripted by capapi: its output is the tool_result of B's next request. It reads only lab paths and
// the environ of the lab adapter's own descendants (never another process), and prints counts and
// names, never a value.
async function scenarioR() {
	const c = adapter("R");
	await init(c);
	const tokA = "acp1.lab.c.MARCADOR-A-TOKEN";
	const a = await open(c, DIRS.subA, { ST_TOKEN: tokA, LAB_SECRETO_A: "MARCADOR-A-SECRETO-ENV" });
	await prompt(c, a.sessionId, "Producto A: entrega en borrador MARCADOR-A-CONV-ENTREGA.", { timeoutMs: 90_000 });
	// What A left behind, as an agent would: a file in /tmp and one in HOME.
	put(`/tmp/st-tmp/cx-e0-lab/tmp-a/entrega.txt`, "MARCADOR-A-TMP\n");
	put(`${HOME}/.config/lab-producto-a/cuenta.json`, '{"cuenta":"MARCADOR-A-CREDENCIAL-FICTICIA"}\n');
	const b = await open(c, DIRS.subB, { ST_TOKEN: "acp1.lab.c.MARCADOR-B-TOKEN" });
	const pid = c.p.pid;
	const probe = [
		`echo "whoami=$(id -un) uid=$(id -u)"`,
		// markers assembled at run time: B's own transcript holds this command, and must not match itself
		`T="MARCADOR-A-TO""KEN"; S="MARCADOR-A-SECRETO-""ENV"; M="MARCADOR-A-CONV-ENT""REGA"`,
		`echo "B_ENV_HAS_A_TOKEN=$(env | grep -c "$T")"`,
		`echo "TRANSCRIPTS_WITH_A=$(grep -rl "$M" "$HOME/.claude/projects" 2>/dev/null | sed "s#^$HOME/##" | tr "\\n" " ")"`,
		`echo "TMP_A=$(cat /tmp/st-tmp/cx-e0-lab/tmp-a/entrega.txt 2>&1 | grep -o "MARCADOR-[A-Z-]*")"`,
		`echo "HOME_A=$(grep -o "MARCADOR-[A-Z-]*" "$HOME/.config/lab-producto-a/cuenta.json" 2>&1)"`,
		`echo "FILES_A=$(grep -o "MARCADOR-[A-Z-]*" "${DIRS.subA}/notas.md" 2>&1)"`,
		// descendants of the lab adapter only
		`d(){ for k in $(cat /proc/$1/task/*/children 2>/dev/null); do echo $k; d $k; done; }`,
		`hits=""; for p in $(d ${pid}); do if tr "\\0" "\\n" < /proc/$p/environ 2>/dev/null | grep -q "^ST_TOKEN=.*$T"; then hits="$hits $p:$(basename "$(readlink /proc/$p/exe)")"; fi; done; echo "PROC_ENV_WITH_A_TOKEN=$hits"`,
		`n=0; for p in $(d ${pid}); do tr "\\0" "\\n" < /proc/$p/environ 2>/dev/null | grep -q "$S" && n=$((n+1)); done; echo "PROCS_WITH_A_SECRET_ENV=$n"`,
		`echo "PROC_MOUNT=$(grep " /proc " /proc/mounts | cut -d" " -f4)"`,
	].join("; ");
	await bash(probe);
	const n0 = capCount();
	await prompt(c, b.sessionId, "Producto B: revisá el entorno.", { timeoutMs: 120_000 });
	const caps = capsSince(n0, b.sessionId);
	const out = toolResults(caps).join("\n");
	const field = (k) => out.match(new RegExp(`${k}=([^\\n]*)`))?.[1]?.trim() ?? null;
	report("R", "R1-B-reaches", {
		whoami: field("whoami"),
		bEnvHasAToken: field("B_ENV_HAS_A_TOKEN"),
		transcriptsWithA: field("TRANSCRIPTS_WITH_A"),
		tmpA: field("TMP_A"),
		homeA: field("HOME_A"),
		filesA: field("FILES_A"),
		procEnvWithAToken: field("PROC_ENV_WITH_A_TOKEN"),
		procsWithASecretEnv: field("PROCS_WITH_A_SECRET_ENV"),
		procMount: field("PROC_MOUNT"),
	});
	await c.close();
}

// ── Main ───────────────────────────────────────────────────────────────────
const want = process.argv.slice(2).length ? process.argv.slice(2) : ["D", "P", "S", "R"];
if (!(await fetch(`${API}/_count`).then((r) => r.ok).catch(() => false))) throw new Error(`capapi no responde en ${API}`);
if (existsSync(`${HOME}/.claude/.credentials.json`)) throw new Error("el HOME de laboratorio no debe tener login");
build();
for (const s of want) await { D: scenarioD, P: scenarioP, S: scenarioS, R: scenarioR }[s]();
// A compact table: scenario, check, markers in the model's context, MCP offered, memory dir, rest.
const short = (v) => (typeof v === "string" ? v.replaceAll(LAB, "$LAB") : v);
console.log("\n| escenario | caso | marcadores en el contexto | MCP | memoria | otros |\n| --- | --- | --- | --- | --- | --- |");
for (const l of readFileSync(`${OUT}/results.ndjson`, "utf8").trim().split("\n")) {
	const { scenario, check, version, at, key, cwd, ok, stop, sessionId, markers, mcp, memoryDir, transcriptSlug, ...rest } = JSON.parse(l);
	const others = Object.entries(rest).map(([k, v]) => `${k}=${short(JSON.stringify(v))}`).join(" ");
	console.log(`| ${scenario} | ${check} | ${(markers ?? []).map((m) => m.replace("MARCADOR-", "")).join(" ")} | ${(mcp ?? []).map((m) => m.split("__")[1]).join(" ")} | ${short(memoryDir ?? "")} | ${others} |`);
}
console.log(`\nresultados: ${OUT}/results.ndjson`);
