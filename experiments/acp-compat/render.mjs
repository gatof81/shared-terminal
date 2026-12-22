#!/usr/bin/env node
// Renders $OUT/*/report.json as one Markdown comparison: node render.mjs > matrix.md
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const OUT = process.env.OUT ?? "/tmp/st-tmp/acp-sonda/out";
const reports = readdirSync(OUT)
	.filter((d) => existsSync(join(OUT, d, "report.json")))
	.map((d) => JSON.parse(readFileSync(join(OUT, d, "report.json"), "utf8")));

const yes = (v) => (v ? "sí" : "no");
const caps = (r) => r.initialize.result?.agentCapabilities ?? {};
const air = (r) => r.initialize.result?._meta?.jetbrains?.air?.capabilities ?? [];
const sess = (r) => r.sessionNew.result;
const err = (x) => (x?.ok ? "ok" : `${x?.error?.code ?? "timeout"} ${String(x?.error?.message ?? "").slice(0, 50)}`);
const method = (r, m) => r.methods[m]?.verdict?.replace(/^error (-?\d+):.*/, "error $1") ?? "—";
const cfg = (r, cat) => {
	const o = sess(r)?.configOptions?.find((x) => x.category === cat);
	return o ? `\`${o.id}\` (${o.options?.length ?? 0} valores)` : "—";
};

const rows = [
	["Adaptador", (r) => `${r.initialize.result?.agentInfo?.name ?? "?"} ${r.initialize.result?.agentInfo?.version ?? ""}`],
	["Variables extra", (r) => r.extraEnv.join(", ") || "ninguna"],
	["Protocolo", (r) => r.initialize.result?.protocolVersion],
	["Instalación (MB)", (r) => r.installMB ?? "—"],
	["Arranque → initialize (ms)", (r) => r.startToInitMs],
	["Reposo sin sesión: RSS MB / CPU %", (r) => `${r.idle?.rssMB} / ${r.idle?.cpuPct}`],
	["Reposo con 2 sesiones: RSS MB / CPU %", (r) => `${r.idleWithSessions?.rssMB} / ${r.idleWithSessions?.cpuPct}`],
	["Procesos con sesiones", (r) => (r.idleWithSessions?.procs ?? []).map((p) => p.comm).join(", ")],
	["authMethods", (r) => (r.initialize.result?.authMethods ?? []).map((m) => m.id).join(", ")],
	["terminal-auth", (r) => yes((r.initialize.result?.authMethods ?? []).some((m) => m._meta?.["terminal-auth"]))],
	["AIR asyncTasks", (r) => yes(air(r).includes("asyncTasks"))],
	["AIR (resto)", (r) => air(r).filter((c) => c !== "asyncTasks").join(", ") || "—"],
	["loadSession", (r) => yes(caps(r).loadSession)],
	["sessionCapabilities", (r) => Object.keys(caps(r).sessionCapabilities ?? {}).join(", ")],
	["MCP (http/sse/acp)", (r) => Object.entries(caps(r).mcpCapabilities ?? {}).filter(([, v]) => v).map(([k]) => k).join(", ") + " + stdio"],
	["session/new sin login", (r) => err(r.sessionNew)],
	["Modos", (r) => (sess(r)?.modes?.availableModes ?? []).map((m) => m.id).join(", ") || "—"],
	["Opción de modelo", (r) => cfg(r, "model")],
	["Opción de razonamiento", (r) => cfg(r, "thought_level")],
	["models (set_model)", (r) => (sess(r)?.models ? `${sess(r).models.availableModels.length} ids` : "—")],
	...["session/set_config_option", "session/set_mode", "session/set_model", "session/prompt", "session/list", "session/load", "session/resume", "session/fork", "session/close"].map(
		(m) => [m, (r) => method(r, m)],
	),
	["Sigue vivo tras session/cancel", (r) => yes(r.aliveAfterCancel)],
	["Lo que escribe en HOME", (r) => Object.keys(r.home?.groups ?? {}).map((k) => k.replace(/-(wal|shm)$/, "")).filter((k, i, a) => a.indexOf(k) === i).join(", ")],
];

const names = reports.map((r) => r.name);
console.log(`| | ${names.join(" | ")} |`);
console.log(`|---|${names.map(() => "---").join("|")}|`);
for (const [label, f] of rows) console.log(`| ${label} | ${reports.map((r) => String(f(r) ?? "—").replaceAll("|", "\\|")).join(" | ")} |`);
