#!/usr/bin/env node
// Every turn of the battery ($LAB/b1a-turns.ndjson) as one Markdown file per case, to classify by
// hand against the oracle (plan-pruebas-8b1 §4.1 «Cómo se juzga») and to share whole in the report.
//   node report.mjs <out dir> [case prefix…]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const LAB = process.env.LAB ?? "/tmp/st-tmp/e8b1a-qa/lab";
const [out, ...only] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const turns = readFileSync(`${LAB}/b1a-turns.ndjson`, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const byCase = new Map();
for (const t of turns) {
	const id = t.case.split(" ")[0];
	if (only.length && !only.some((p) => id.startsWith(p))) continue;
	if (!byCase.has(id)) byCase.set(id, []);
	byCase.get(id).push(t);
}
const sum = (u) => (u?.[0]?.usage ?? {});
for (const [id, ts] of byCase) {
	const lines = [`# ${id} — ${ts.length} turnos`, ""];
	for (const t of ts) {
		const u = sum(t.usage);
		const memChanged = JSON.stringify(t.before?.mem) !== JSON.stringify(t.after?.mem);
		lines.push(
			`## ${t.case} · mensaje #${t.id} · ${t.profile ?? ""}`,
			"",
			`- Pedido: «${t.q}»`,
			`- Estado ${t.state}, ${t.ms} ms, modelos ${t.models?.join(" + ")}; tokens: leídos de caché ${u.cachedReadTokens ?? "?"}, escritos ${u.cachedWriteTokens ?? "?"}, salida ${u.outputTokens ?? "?"}`,
			`- Herramientas: ${t.tools.map((x) => `\`${x}\``).join(", ") || "ninguna"}`,
			`- Memoria ${memChanged ? "**cambió**" : "igual"}; conocimiento del espacio ${JSON.stringify(t.before?.kn) === JSON.stringify(t.after?.kn) ? "igual" : "**cambió**"}; mensajes del Manager ${t.before?.sent} → ${t.after?.sent}`,
			"",
			"```text",
			t.text,
			"```",
			"",
		);
	}
	writeFileSync(`${out}/${id}.md`, lines.join("\n"));
	console.log(`${out}/${id}.md ${ts.length}`);
}
