#!/usr/bin/env node
// Per case of the 8D battery: runs, failed checks by name, tokens per turn (the unit of E8D-O1).
//   node summary.mjs [$LAB]
import { readFileSync } from "node:fs";
const LAB = process.argv[2] ?? process.env.LAB ?? "/tmp/st-tmp/e8d-qa/lab";
const rows = readFileSync(`${LAB}/d8-results.ndjson`, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const turns = readFileSync(`${LAB}/d8-turns.ndjson`, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const by = new Map();
for (const r of rows) {
	if (!r.name) continue;
	const id = r.case.split(" ")[0];
	const c = by.get(id) ?? { runs: new Set(), fails: new Map(), n: 0 };
	c.runs.add(r.case.split(" ")[1]);
	c.n++;
	if (!r.ok) {
		const k = r.name.replace(/^\S+ #\d+( \S+)?: /, "").replace(/#\d+/, "");
		c.fails.set(k, [...(c.fails.get(k) ?? []), r.case]);
	}
	by.set(id, c);
}
const tok = (u) => (u ?? []).reduce((n, e) => n + (e?.usage?.inputTokens ?? 0) + (e?.usage?.cachedReadTokens ?? 0) + (e?.usage?.cachedWriteTokens ?? 0) + (e?.usage?.outputTokens ?? 0), 0);
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)] : 0; };
let total = 0;
for (const [id, c] of by) {
	const t = turns.filter((x) => x.case?.split(" ")[0] === id).map((x) => tok(x.usage));
	total += t.reduce((a, b) => a + b, 0);
	console.log(`${id}: runs ${c.runs.size}, checks ${c.n}, failed ${[...c.fails.values()].flat().length}; tokens/turn median ${med(t)} max ${Math.max(0, ...t)} (n=${t.length})`);
	for (const [k, v] of c.fails) console.log(`   FAIL ×${v.length} ${k} — ${[...new Set(v)].join(", ")}`);
}
console.log(`total tokens processed: ${total}`);
