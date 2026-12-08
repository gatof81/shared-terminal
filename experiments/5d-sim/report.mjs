#!/usr/bin/env node
// The per-row report of a sim.mjs run (RESULTS json) as Markdown: one section per
// row of #1019 §8, every check with its evidence.
//   node report.mjs /tmp/e5d/final.json "<code under test>" > RESULTS.md
import { readFileSync } from "node:fs";

const [file, code = "?"] = process.argv.slice(2);
const run = JSON.parse(readFileSync(file, "utf8"));
const TITLES = {
	setup: "Laboratorio",
	S1: "PR con CI que falla, se corrige y pasa",
	S2: "El agente espera un resultado externo y continúa solo",
	S3: "Merge que desbloquea otra tarea",
	S4: "Deploy autorizado y su verificación",
	S5: "Eventos duplicados",
	S6: "Eventos obsoletos",
	S7: "Eventos fuera de orden",
	S8: "Pérdida de conectividad",
	S9: "Reinicio del backend",
	S10: "Reinicio de ACP",
	S11: "Agentes ocupados",
	S12: "Falta de slots",
	S13: "Tareas canceladas",
	S14: "Presupuestos agotados",
	S15: "Eventos de proyectos diferentes",
	S16: "Eventos sin destinatario identificable",
	S17: "Bucles provocados a propósito",
	S18: "Contenido externo que intenta inducir acciones",
	S19: "Automatización desactivada (off/observe/active, parada general)",
	S20: "Aprobaciones humanas obligatorias",
	S21: "Recuperación de datos y acontecimientos pendientes",
};
const cell = (s) => String(s ?? "").replace(/\|/g, "\\|").replace(/\s+/g, " ").slice(0, 220);
const ev = (e) => (e === null || e === undefined ? "" : cell(typeof e === "string" ? e : JSON.stringify(e)));
const by = new Map();
for (const r of run.results) by.set(r.scenario, [...(by.get(r.scenario) ?? []), r]);
const out = [];
out.push(`# 5D — matriz de 21 escenarios: resultados`, "");
out.push(`Código: ${code} · corrida ${run.prefix} · **${run.pass} PASS / ${run.fail} FAIL**`, "");
out.push("| Fila | Escenario | Resultado |", "|---|---|---|");
for (const [k, rs] of by) {
	if (k === "summary") continue;
	const checks = rs.filter((r) => "ok" in r);
	const fails = checks.filter((r) => !r.ok).length;
	out.push(`| ${k} | ${TITLES[k] ?? k} | ${fails ? `**FAIL** (${fails}/${checks.length})` : `PASS (${checks.length}/${checks.length})`} |`);
}
for (const [k, rs] of by) {
	if (k === "summary") continue;
	out.push("", `## ${k} — ${TITLES[k] ?? k}`, "", "| | Comprobación | Evidencia |", "|---|---|---|");
	for (const r of rs) out.push("ok" in r ? `| ${r.ok ? "PASS" : "**FAIL**"} | ${cell(r.name)} | ${ev(r.evidence)} |` : `| nota | ${cell(r.note)} | |`);
}
console.log(out.join("\n"));
