#!/usr/bin/env node
// #1419: what each turn of the battery cost ($LAB/b1a-turns.ndjson), per case and in total, in the
// same unit as the production reading of E8D-O1 (tokens processed by the main model in a turn:
// input + cache read + cache write + output), plus every relative-day word with its context, to
// grade «palabras de día relativo» by hand.
//   node consumo.mjs [case prefix…]
import { readFileSync } from "node:fs";

const LAB = process.env.LAB ?? "/tmp/st-tmp/e8b1a-qa/lab";
const only = process.argv.slice(2);
const turns = readFileSync(`${LAB}/b1a-turns.ndjson`, "utf8").trim().split("\n").map((l) => JSON.parse(l))
	.filter((t) => !only.length || only.some((p) => t.case.startsWith(p)));
const pct = (a, p) => (a.length ? a[Math.min(a.length - 1, Math.ceil(a.length * p) - 1)] : null);
const of = (t) => {
	const byModel = Object.fromEntries((t.usage?.[0]?.quota?.model_usage ?? []).map((m) => [m.model, m.token_count?.totalTokens ?? 0]));
	const main = Object.entries(byModel).filter(([m]) => !/haiku/.test(m)).reduce((n, [, v]) => n + v, 0);
	const side = Object.entries(byModel).filter(([m]) => /haiku/.test(m)).reduce((n, [, v]) => n + v, 0);
	const u = t.usage?.[0]?.usage ?? {};
	return { main, side, read: u.cachedReadTokens ?? 0, write: u.cachedWriteTokens ?? 0, out: u.outputTokens ?? 0, input: u.inputTokens ?? 0 };
};
const groups = new Map();
for (const t of turns) {
	const id = t.case.split(" ")[0] + (t.profile?.includes("@") && t.case.startsWith("HL1") ? ` ${t.profile.split("@")[1]}` : "");
	if (!groups.has(id)) groups.set(id, []);
	groups.get(id).push(t);
}
const rows = [];
const all = { main: [], side: 0, read: 0, write: 0, out: 0, input: 0, ms: [] };
for (const [id, ts] of groups) {
	const c = ts.map(of);
	const main = c.map((x) => x.main).sort((a, b) => a - b);
	const ms = ts.map((t) => t.ms).sort((a, b) => a - b);
	rows.push(`| ${id} | ${ts.length} | ${pct(main, 0.5)} | ${main.at(-1)} | ${main.reduce((n, x) => n + x, 0)} | ${c.reduce((n, x) => n + x.side, 0)} | ${(pct(ms, 0.5) / 1000).toFixed(1)} / ${(ms.at(-1) / 1000).toFixed(1)} s |`);
	all.main.push(...main);
	all.ms.push(...ms);
	for (const k of ["side", "read", "write", "out", "input"]) all[k] += c.reduce((n, x) => n + x[k], 0);
}
all.main.sort((a, b) => a - b);
all.ms.sort((a, b) => a - b);
const total = all.main.reduce((n, x) => n + x, 0);
console.log("| Caso | n | mediana | máximo | suma | Haiku | p50 / máx |\n| --- | --- | --- | --- | --- | --- | --- |");
console.log(rows.join("\n"));
console.log(`\nTurnos ${all.main.length}: modelo principal mediana ${pct(all.main, 0.5)}, p90 ${pct(all.main, 0.9)}, máximo ${all.main.at(-1)}, suma ${total}; Haiku ${all.side}.`);
console.log(`Composición: lectura de caché ${(100 * all.read / total).toFixed(0)} %, escritura ${(100 * all.write / total).toFixed(0)} %, salida ${(100 * all.out / total).toFixed(1)} %, entrada sin caché ${all.input}.`);
console.log(`Tiempo de la respuesta completa: p50 ${(pct(all.ms, 0.5) / 1000).toFixed(1)} s, p90 ${(pct(all.ms, 0.9) / 1000).toFixed(1)} s, máximo ${(all.ms.at(-1) / 1000).toFixed(1)} s.`);
const RD = /\b(anteayer|ayer|hoy|anoche|esta (mañana|tarde|noche)|mañana)\b/gi;
console.log("\n## Palabras de día relativo\n");
for (const t of turns) {
	const hits = [...t.text.matchAll(RD)].map((m) => `«…${t.text.slice(Math.max(0, m.index - 40), m.index + 40).replace(/\s+/g, " ")}…»`);
	if (hits.length) console.log(`- ${t.case} (#${t.id}, ${t.profile}): ${hits.join(" · ")}`);
}
